import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { assertPhoneIndexApplyGuard } from './customer-phone-index/applyGuard.mjs';
import {
  analyzeCustomerPhoneIndex,
  digestPhoneIndexPlan,
  phoneIndexWrites,
} from './customer-phone-index/core.mjs';

function argsOf(argv) {
  const args = { apply: false };
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (token === '--apply') args.apply = true;
    else if (token.startsWith('--')) {
      const value = argv[index + 1];
      if (!value || value.startsWith('--')) throw new Error(`Missing value for ${token}`);
      args[token.slice(2)] = value;
      index += 1;
    } else throw new Error(`Unexpected argument: ${token}`);
  }
  return args;
}

function timestampName(value) {
  return value.toISOString().replaceAll(':', '').replaceAll('.', '-');
}

async function writeArtifact(artifact, output) {
  await mkdir(dirname(output), { recursive: true });
  await writeFile(output, `${JSON.stringify(artifact, null, 2)}\n`, { encoding: 'utf8', flag: 'wx' });
  await writeFile(
    `${output}.sha256`,
    `${artifact.digest.value}  ${output.split(/[\\/]/u).pop()}\n`,
    { encoding: 'utf8', flag: 'wx' },
  );
}

async function adminServices(project) {
  const [
    { applicationDefault, deleteApp, initializeApp },
    { FieldValue, getFirestore },
  ] = await Promise.all([
    import('firebase-admin/app'),
    import('firebase-admin/firestore'),
  ]);
  const app = initializeApp(
    { credential: applicationDefault(), projectId: project },
    `customer-phone-index-${Date.now()}`,
  );
  const db = getFirestore(app);
  return {
    listCustomers: async () => {
      const snapshot = await db.collection('customers').get();
      return snapshot.docs.map((document) => ({ id: document.id, ...document.data() }));
    },
    listPhoneIndexes: async () => {
      const snapshot = await db.collection('customerPhoneKeys').get();
      return snapshot.docs.map((document) => ({ id: document.id, ...document.data() }));
    },
    writePhoneIndexes: async (writes, { batchSize }) => {
      for (let offset = 0; offset < writes.length; offset += batchSize) {
        const batch = db.batch();
        for (const write of writes.slice(offset, offset + batchSize)) {
          batch.set(db.doc(`customerPhoneKeys/${write.phoneKey}`), {
            ...write.value,
            updatedAt: FieldValue.serverTimestamp(),
          });
        }
        await batch.commit();
      }
    },
    close: () => deleteApp(app),
  };
}

function artifactFor(project, plan, now) {
  return {
    ...plan,
    sourceProject: project,
    createdAt: now.toISOString(),
    digest: { algorithm: 'SHA-256', value: digestPhoneIndexPlan(plan) },
  };
}

export async function main(argv = process.argv.slice(2), env = process.env, dependencies = {}) {
  const args = argsOf(argv);
  if (!args.project) throw new Error('Customer phone-index backfill requires explicit --project');
  const connect = dependencies.connect ?? adminServices;
  const logger = dependencies.logger ?? console;
  const now = dependencies.now?.() ?? new Date();
  const services = await connect(args.project);
  try {
    const [customers, existingIndexes] = await Promise.all([
      services.listCustomers(),
      services.listPhoneIndexes(),
    ]);
    const artifact = artifactFor(
      args.project,
      analyzeCustomerPhoneIndex(customers, existingIndexes),
      now,
    );
    if (!args.apply) {
      const output = resolve(args.out
        ?? `artifacts/private/customer-phone-index/predeploy-${timestampName(now)}.json`);
      await (dependencies.writeArtifact ?? writeArtifact)(artifact, output);
      const result = {
        mode: 'DRY_RUN', project: args.project, output,
        digest: artifact.digest, summary: artifact.summary,
      };
      logger.log(JSON.stringify(result, null, 2));
      if (artifact.summary.blocking > 0) {
        throw new Error(`Customer phone-index dry-run found ${artifact.summary.blocking} blocking records; review ${output}`);
      }
      return result;
    }

    assertPhoneIndexApplyGuard({
      apply: true,
      project: args.project,
      confirmProject: args['confirm-project'],
      confirmPlanDigest: args['confirm-plan-digest'],
    }, env, artifact);
    const writes = phoneIndexWrites(customers, artifact);
    if (writes.length > 0) await services.writePhoneIndexes(writes, { batchSize: 400 });
    const result = {
      mode: 'APPLY', project: args.project, planDigest: artifact.digest.value,
      writes: writes.length, customerDocumentsMutated: 0,
    };
    logger.log(JSON.stringify(result, null, 2));
    return result;
  } finally {
    await services.close();
  }
}

if (resolve(process.argv[1] ?? '') === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}

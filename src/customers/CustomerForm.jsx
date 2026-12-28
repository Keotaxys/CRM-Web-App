import { useEffect, useState } from 'react';
import { CATEGORY_LIMIT, normalizeCategory } from '../../functions/src/customerCategory';
import { categoryKey, categoryOptions, NO_CATEGORY } from './categoryOptions';
import { CUSTOMER_STATUSES, PRIORITIES } from '../shared/constants';
import { BRANCHES } from '../branches/branches';
import CameraUpload from '../components/CameraUpload';
import Button from '../components/ui/Button';
import CustomSelect from '../components/ui/CustomSelect';
import GlassCard from '../components/ui/GlassCard';
import Input from '../components/ui/Input';
import Textarea from '../components/ui/Textarea';
import DateField from '../components/ui/DateField';
import {
  birthDateFromInput,
  birthDateToInput,
  isValidBirthDate,
} from '../shared/birthday';
import { laosTodayKey } from '../shared/dateTime';

const GOOGLE_MAPS_HOME = 'https://www.google.com/maps';
const statusOptions = CUSTOMER_STATUSES.map((value) => ({ value, label: value }));
const priorityOptions = PRIORITIES.map((value) => ({ value, label: value }));
const branchOptions = BRANCHES.map((branch) => ({ value: branch.id, label: branch.label }));

export default function CustomerForm({
  initial = {}, initialFiles = {}, onSubmit, busy = false, admin = false,
  branchId, records = [], subscribeCategories, locationProvider = globalThis.navigator?.geolocation,
}) {
  const [values, setValues] = useState({
    name: '',
    phone: '',
    address: '',
    status: CUSTOMER_STATUSES[0],
    priority: PRIORITIES[0],
    note: '',
    gps: '',
    branchId: branchId || '010',
    ...initial,
    birthDateInput: birthDateToInput(initial.birthDate),
  });
  const [customerPhoto, setCustomerPhoto] = useState(initialFiles.customerPhoto ?? null); const [placePhoto, setPlacePhoto] = useState(initialFiles.placePhoto ?? null);
  const [locating, setLocating] = useState(false); const [locationStatus, setLocationStatus] = useState(null);
  const [birthDateError, setBirthDateError] = useState('');
  const [catalog, setCatalog] = useState(null);
  const [newCategory, setNewCategory] = useState(null);
  const [categoryError, setCategoryError] = useState('');
  const target = admin ? values.branchId : branchId;
  useEffect(() => {
    if (!target || !subscribeCategories) return;
    return subscribeCategories(target,
      (names) => setCatalog({ branchId: target, names }),
      () => setCatalog({ branchId: target, failed: true, names: [] }));
  }, [target, subscribeCategories]);
  const currentCatalog = catalog?.branchId === target ? catalog : null;
  const categories = categoryOptions([
    values.category,
    ...(currentCatalog?.names ?? []),
    ...records.filter((record) => record.values?.branchId === target).map((record) => record.values?.category),
  ]);
  const switchBranch = (next) => {
    if (next === values.branchId) return;
    setValues({ ...values, branchId: next, category: null });
    setNewCategory(null);
    setCategoryError('');
  };
  const field = (name) => ({ value: values[name] ?? '', onChange: (event) => setValues({ ...values, [name]: event.target.value }) });
  const useCurrentLocation = () => {
    setLocationStatus(null);
    if (!locationProvider?.getCurrentPosition) {
      setLocationStatus({ error: true, message: 'ອຸປະກອນນີ້ບໍ່ຮອງຮັບການດຶງຕຳແໜ່ງ.' });
      return;
    }
    setLocating(true);
    try {
      locationProvider.getCurrentPosition(
        ({ coords }) => {
          const mapUrl = `${GOOGLE_MAPS_HOME}?q=${coords.latitude},${coords.longitude}`;
          setValues((current) => ({ ...current, gps: mapUrl }));
          setLocationStatus({ error: false, message: 'ດຶງຕຳແໜ່ງປັດຈຸບັນແລ້ວ' });
          setLocating(false);
        },
        (error) => {
          const message = error?.code === 1
            ? 'ກະລຸນາອະນຸຍາດໃຫ້ເຂົ້າເຖິງຕຳແໜ່ງ ແລ້ວລອງໃໝ່.'
            : error?.code === 3
              ? 'ການດຶງຕຳແໜ່ງໃຊ້ເວລາດົນເກີນໄປ. ກະລຸນາລອງໃໝ່.'
              : 'ບໍ່ສາມາດຫາຕຳແໜ່ງປັດຈຸບັນໄດ້. ກະລຸນາລອງໃໝ່.';
          setLocationStatus({ error: true, message });
          setLocating(false);
        },
        { enableHighAccuracy: true, timeout: 12_000, maximumAge: 0 },
      );
    } catch {
      setLocationStatus({ error: true, message: 'ບໍ່ສາມາດຫາຕຳແໜ່ງປັດຈຸບັນໄດ້. ກະລຸນາລອງໃໝ່.' });
      setLocating(false);
    }
  };
  const mapHref = /^https?:\/\//i.test(values.gps) ? values.gps : GOOGLE_MAPS_HOME;
  const submit = (event) => {
    event.preventDefault();
    let category = values.category || null;
    if (newCategory !== null) {
      try {
        const name = normalizeCategory(newCategory);
        if (!name || [NO_CATEGORY, 'ທຸກໝວດໝູ່'].includes(name)) {
          setCategoryError('ກະລຸນາປ້ອນຊື່ໝວດໝູ່ໃໝ່');
          return;
        }
        category = categories.find(({ label }) => label.toLowerCase() === name.toLowerCase())?.label ?? name;
      } catch {
        setCategoryError('ກະລຸນາໃຊ້ຊື່ໝວດໝູ່ແຖວດຽວ ບໍ່ເກີນ ' + CATEGORY_LIMIT + ' ຕົວອັກສອນ');
        return;
      }
    }
    let birthDate;

    try {
      birthDate = birthDateFromInput(values.birthDateInput);
    }
    catch {
      setBirthDateError('ວັນເກີດບໍ່ຖືກຕ້ອງ');
      return;
    }

    if (birthDate && !isValidBirthDate(birthDate, laosTodayKey())) {
      setBirthDateError('ວັນເກີດຕ້ອງບໍ່ເກີນມື້ນີ້');
      return;
    }

    setBirthDateError('');
    const payload = {
      ...values,
      category,
      birthDate,
    };
    delete payload.birthDateInput;
    onSubmit(payload, { customerPhoto, placePhoto });
  };

  return <GlassCard as="form" padded className="form-stack" onSubmit={submit}>
    <div className="form-grid"><Input id="customer-name" label="ຊື່ລູກຄ້າ" required {...field('name')}/><Input id="customer-phone" label="ເບີໂທ" required {...field('phone')}/></div>
    {admin && !initial.id && <CustomSelect id="customer-branch" label="ສາຂາ" value={values.branchId} onChange={switchBranch} options={branchOptions}/>}
    <Textarea id="customer-address" label="ທີ່ຢູ່" rows="2" {...field('address')}/><div className="form-grid"><CustomSelect id="customer-status" label="ສະຖານະ" value={values.status} onChange={(nextValue) => setValues({ ...values, status: nextValue })} options={statusOptions}/><CustomSelect id="customer-priority" label="ຄວາມສຳຄັນ" value={values.priority} onChange={(nextValue) => setValues({ ...values, priority: nextValue })} options={priorityOptions}/></div>
    <div className="birth-date-field"><DateField id="customer-birth-date" type="date" label="ວັນເກີດ (ບໍ່ບັງຄັບ)" value={values.birthDateInput} max={laosTodayKey()} error={birthDateError} onChange={(event) => { setBirthDateError(''); setValues({ ...values, birthDateInput: event.target.value }); }}/>{values.birthDateInput && <Button variant="neutral" size="sm" type="button" onClick={() => { setBirthDateError(''); setValues({ ...values, birthDateInput: '' }); }}>ລ້າງວັນເກີດ</Button>}</div>
    <div className="customer-category">
      <div className="customer-category__row">
        {newCategory === null ? <>
          <CustomSelect id="customer-category" label="ໝວດໝູ່ລູກຄ້າ" searchable
            searchPlaceholder="ຄົ້ນຫາໝວດໝູ່" value={categoryKey(values.category)} disabled={busy}
            options={[{ value: '', label: NO_CATEGORY }, ...categories]}
            onChange={(key) => setValues({ ...values, category: categories.find((item) => item.value === key)?.label ?? null })}/>
          <Button variant="secondary" disabled={busy} onClick={() => setNewCategory('')}>
            <span aria-hidden="true">+</span> ເພີ່ມໝວດໝູ່
          </Button>
        </> : <>
          <Input id="new-category" label="ຊື່ໝວດໝູ່ໃໝ່" value={newCategory} autoFocus
            disabled={busy} error={categoryError} placeholder="ປ້ອນຊື່ໝວດໝູ່"
            onChange={(event) => { setNewCategory(event.target.value); setCategoryError(''); }}/>
          <Button variant="neutral" disabled={busy}
            onClick={() => { setNewCategory(null); setCategoryError(''); }}>ຍົກເລີກ</Button>
        </>}
      </div>
      {newCategory !== null && <p className="helper-text">ເມື່ອບັນທຶກລູກຄ້າ ສາຂາຈະໃຊ້ຊື່ໝວດໝູ່ນີ້ໄດ້ອີກ.</p>}
      {currentCatalog?.failed && <p role="status" className="helper-text">ໂຫຼດໝວດໝູ່ຂອງສາຂາບໍ່ສຳເລັດ. ຍັງສາມາດປ້ອນຊື່ໄດ້.</p>}
    </div>
    <Textarea id="customer-note" label="ໝາຍເຫດ" rows="3" {...field('note')}/>
    <div className="location-field"><Input id="customer-gps" label="ລິ້ງແຜນທີ່ / ພິກັດ GPS" type="url" inputMode="url" {...field('gps')}/><div className="location-actions"><Button variant="secondary" disabled={locating} onClick={useCurrentLocation}><span className="material-symbols-outlined" aria-hidden="true">my_location</span>{locating ? 'ກຳລັງດຶງຕຳແໜ່ງ...' : 'ໃຊ້ຕຳແໜ່ງປັດຈຸບັນ'}</Button><a className="ui-button ui-button--neutral ui-button--md" href={mapHref} target="_blank" rel="noreferrer"><span className="material-symbols-outlined" aria-hidden="true">map</span>ເປີດແຜນທີ່</a></div>{locationStatus && <p role={locationStatus.error ? 'alert' : 'status'} className={locationStatus.error ? 'location-message error' : 'location-message success'}>{locationStatus.message}</p>}</div>
    <div className="form-grid"><CameraUpload label="ຮູບລູກຄ້າ" actionLabel="ເລືອກຮູບລູກຄ້າ" changeActionLabel="ປ່ຽນຮູບລູກຄ້າ" file={customerPhoto} onChange={setCustomerPhoto}/><CameraUpload label="ຮູບຮ້ານ / ສະຖານທີ່" actionLabel="ເລືອກຮູບຮ້ານ ຫຼື ສະຖານທີ່" changeActionLabel="ປ່ຽນຮູບຮ້ານ ຫຼື ສະຖານທີ່" file={placePhoto} onChange={setPlacePhoto}/></div>
    <p className="helper-text">ຮູບຈະຖືກບີບອັດ ແລະຈັດການໃນ 2 ຊ່ອງເທົ່ານັ້ນ.</p><Button type="submit" busy={busy}>{busy ? 'ກຳລັງບັນທຶກ...' : 'ບັນທຶກ'}</Button>
  </GlassCard>;
}

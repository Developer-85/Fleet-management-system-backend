import * as XLSX from 'xlsx';

const normalizeHeader = (h) =>
  String(h || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');

const HEADER_ALIASES = {
  vehicleid: 'vehicleId',
  id: 'vehicleId',

  imei: 'imei',
  imeinumber: 'imei',
  imeiserialnumber: 'imei',
  deviceid: 'imei',
  deviceimei: 'imei',
  telematicsimei: 'imei',
  telematicsdeviceimeiserialnumber: 'imei',
  trackerid: 'imei',
  trackerimei: 'imei',
  iotid: 'imei',

  name: 'name',
  vehiclename: 'name',
  plate: 'plate',
  registration: 'plate',
  vehicleregistrationnumber: 'plate',
  permanentregnumber: 'plate',
  type: 'type',
  vehicletype: 'type',
  assettype: 'assetType',
  carttype: 'cartType',
  oem: 'oem',
  make: 'oem',
  manufacturer: 'oem',
  model: 'model',
  vehiclemodel: 'model',
  variant: 'variant',
  color: 'color',
  colour: 'color',
  chassisnumber: 'chassisNumber',
  chassisno: 'chassisNumber',
  chassis: 'chassisNumber',
  vin: 'chassisNumber',
  deliverydate: 'deliveryDate',
  regtype: 'regType',
  registrationtype: 'regType',
  registrationdate: 'registrationDate',
  permregdate: 'registrationDate',
  tempregnumber: 'tempRegNumber',
  tempregdate: 'tempRegDate',
  tempregexpiry: 'tempRegExpiry',
  commissiondate: 'commissionDate',

  sim: 'simNumber',
  simnumber: 'simNumber',
  simno: 'simNumber',
  simcardnumber: 'simNumber',
  devicesimcardnumber: 'simNumber',
  firmware: 'firmware',
  datasourceplatform: 'dataSourcePlatform',
  locked: 'locked',

  batteryserial: 'batterySerial',
  batteryserialno: 'batterySerial',
  batteryserialnumber: 'batterySerial',
  batterycapacitykwh: 'batteryCapacityKwh',
  capacitykwh: 'batteryCapacityKwh',
  batterycapacityah: 'batteryCapacityAh',
  capacityah: 'batteryCapacityAh',
  batterychemistry: 'batteryChemistry',
  chemistry: 'batteryChemistry',
  batterytype: 'batteryType',
  mounttype: 'batteryType',
  batterynominalvoltage: 'batteryNominalVoltage',
  nominalvoltage: 'batteryNominalVoltage',
  totalrangekm: 'totalRangeKm',
  chargervariant: 'chargerVariant',
  chargerserialno: 'chargerSerialNo',
  chargerserialnumber: 'chargerSerialNo',
  chargercapacity: 'chargerCapacity',

  location: 'location',
  city: 'city',
  hubid: 'hubId',
  customerhubname: 'customerHubName',
  hubname: 'customerHubName',
  hub: 'customerHubName',
  customerhublatlong: 'customerHubLatLong',
  hublatlong: 'customerHubLatLong',
  clientname: 'clientName',
  client: 'clientName',
  customername: 'clientName',
  driver: 'driver',
  drivername: 'driver',
  driverphone: 'driverPhone',
  drivermobile: 'driverPhone',
  hubsupervisorname: 'hubSupervisorName',
  supervisorname: 'hubSupervisorName',
  hubsupervisor: 'hubSupervisorName',
  hubsupervisorphone: 'hubSupervisorPhone',
  supervisorphone: 'hubSupervisorPhone',
  hubsupervisoremail: 'hubSupervisorEmail',
  supervisoremail: 'hubSupervisorEmail',

  insurername: 'insurerName',
  insurer: 'insurerName',
  insuranceexpiry: 'insuranceExpiry',
  insuranceexpirydate: 'insuranceExpiry',
  insurancestatus: 'insuranceStatus',
  insuranceattachment: 'insuranceAttachment',
  fitnessexpiry: 'fitnessExpiry',
  fitnessexpirydate: 'fitnessExpiry',
  warrantystartdate: 'warrantyStartDate',
  batterywarrantystartdate: 'warrantyStartDate',
  warrantyduration: 'warrantyDuration',
  warrantyexpiry: 'warrantyExpiry',
  warrantycycles: 'warrantyCycles',
  warrantykm: 'warrantyKm',
  warrantykilometers: 'warrantyKm',
  amccoverage: 'amcCoverage',
  amcstartdate: 'amcStartDate',
  amcenddate: 'amcEndDate',

  financingtype: 'financingType',
  ownername: 'ownerName',
  assetownership: 'ownerName',
  hypothecation: 'hypothecation',
  hypothecatedto: 'hypothecatedTo',
  invoicenumber: 'invoiceNumber',
  saletaxinvoiceno: 'invoiceNumber',
  invoicedate: 'invoiceDate',
  invoicevalue: 'invoiceValue',
};

export function parseVehicleSpreadsheet(buffer) {
  const workbook = XLSX.read(buffer, { type: 'buffer' });
  const firstSheetName = workbook.SheetNames[0];
  if (!firstSheetName) return [];

  const sheet = workbook.Sheets[firstSheetName];
  const rawRows = XLSX.utils.sheet_to_json(sheet, { defval: '', raw: false });

  return rawRows
    .map((rawRow, idx) => {
      const mapped = { _rowNumber: idx + 2 };
      let hasAnyValue = false;

      for (const [colName, cellVal] of Object.entries(rawRow)) {
        const field = HEADER_ALIASES[normalizeHeader(colName)];
        if (!field) continue;
        const val = typeof cellVal === 'string' ? cellVal.trim() : cellVal;
        if (val !== '' && val !== null && val !== undefined) {
          hasAnyValue = true;
        }
        mapped[field] = val;
      }

      return hasAnyValue ? mapped : null;
    })
    .filter(Boolean);
}

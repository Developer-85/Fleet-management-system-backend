import { randomUUID } from 'node:crypto';
import VehicleMetadata from '../models/Vehicle.js';
import ApiError from '../utils/ApiError.js';
import * as bf from '../services/batteryFlow.service.js';
import {
  filterByUserDepots,
  findMetadataState,
  isArchivedVehicle,
  matchMeta,
} from '../services/vehicle.service.js';
import { resolveVehicleContext } from '../services/vehicleContext.service.js';
import { parseVehicleSpreadsheet } from '../utils/vehicleExcelParser.js';
import { mergeVehicleRecord, pickNonBatteryFlowFields } from '../utils/vehicleMapper.js';

const PREVIEW_TTL_MS = 60 * 60 * 1000;
const BULK_PREVIEW_COOKIE = 'bulkVehiclePreviewId';
const SINGLE_PREVIEW_COOKIE = 'vehiclePreviewId';

const previewCookieOptions = {
  httpOnly: true,
  secure: process.env.NODE_ENV === 'production',
  sameSite: 'strict',
  path: '/api/vehicles',
  maxAge: PREVIEW_TTL_MS,
};

const clearPreviewCookieOptions = {
  httpOnly: true,
  secure: process.env.NODE_ENV === 'production',
  sameSite: 'strict',
  path: '/api/vehicles',
};

const getCookie = (req, name) => {
  const cookie = (req.headers?.cookie || '')
    .split(';')
    .map((part) => part.trim())
    .find((part) => part.startsWith(`${name}=`));
  return cookie ? decodeURIComponent(cookie.slice(name.length + 1)) : '';
};

const bulkPreviewStore = new Map();

const pruneExpiredPreviews = () => {
  const now = Date.now();
  for (const [key, entry] of bulkPreviewStore.entries()) {
    if (entry.expiresAt <= now) bulkPreviewStore.delete(key);
  }
};

const consumeStagedPreview = (req, res, cookieName) => {
  const stagedPreviewId = req.body?.previewId || (req.body?.confirm === true ? getCookie(req, cookieName) : '');
  if (!stagedPreviewId && req.body?.confirm !== true) {
    return null;
  }

  pruneExpiredPreviews();
  const { confirm } = req.body || {};
  if (confirm !== true) {
    throw new ApiError(400, 'Set confirm: true to apply the previewed update');
  }
  if (!stagedPreviewId) {
    throw new ApiError(404, 'Preview session not found or expired');
  }

  const entry = bulkPreviewStore.get(stagedPreviewId);
  if (!entry || entry.expiresAt <= Date.now()) {
    bulkPreviewStore.delete(stagedPreviewId);
    res.clearCookie(cookieName, clearPreviewCookieOptions);
    throw new ApiError(404, 'Preview session not found or expired');
  }
  if (entry.userId !== String(req.user._id)) {
    throw new ApiError(403, 'You do not have access to this preview session');
  }

  return { stagedPreviewId, entry };
};

const computeFieldDiff = (updates, existingMeta = {}) => {
  const changes = {};
  const changedUpdates = {};
  for (const [field, newVal] of Object.entries(updates)) {
    const currentVal = existingMeta[field] ?? null;
    if (JSON.stringify(currentVal) !== JSON.stringify(newVal)) {
      changes[field] = { from: currentVal, to: newVal };
      changedUpdates[field] = newVal;
    }
  }
  return { changes, changedUpdates };
};

const extractBulkRows = (req) => {
  let rows = [];
  if (req.file?.buffer) {
    rows = parseVehicleSpreadsheet(req.file.buffer);
  } else if (Array.isArray(req.body?.vehicles)) {
    rows = req.body.vehicles;
  }

  if (!Array.isArray(rows) || rows.length === 0) {
    throw new ApiError(400, 'Upload an Excel/CSV file or provide a non-empty vehicles array');
  }
  return rows;
};

const prepareBulkVehicleUpdates = async (rows, user) => {
  const [{ vehicles: bfVehicles }, metaState] = await Promise.all([
    bf.getFleetVehicles(false),
    findMetadataState(),
  ]);

  const bfById = new Map();
  const bfByImei = new Map();
  bfVehicles.forEach((v) => {
    const id = v.vehicle_id || v.id;
    if (id) bfById.set(String(id).trim(), v);
    if (v.imei) bfByImei.set(String(v.imei).trim().toUpperCase(), v);
  });

  const ops = [];
  const preview = [];
  const unmatched = [];
  const unauthorized = [];
  const archived = [];
  const skippedBatteryFlowFieldsSet = new Set();
  let matchedCount = 0;
  let unchangedCount = 0;

  rows.forEach((row, index) => {
    const rowLabel = row._rowNumber ?? index + 1;
    const rawImei = row.imei || row.deviceId ? String(row.imei || row.deviceId).trim() : '';
    const rawVehicleId = row.vehicleId || row.id ? String(row.vehicleId || row.id).trim() : '';

    if (!rawImei && !rawVehicleId) {
      unmatched.push({ row: rowLabel, reason: 'Missing imei or vehicleId' });
      return;
    }

    const bfVehicle =
      (rawImei && bfByImei.get(rawImei.toUpperCase())) ||
      (rawVehicleId && bfById.get(rawVehicleId)) ||
      null;

    if (!bfVehicle) {
      unmatched.push({
        row: rowLabel,
        imei: rawImei || null,
        vehicleId: rawVehicleId || null,
        reason: 'No matching vehicle found in BatteryFlow',
      });
      return;
    }

    matchedCount += 1;
    const canonicalId = bfVehicle.vehicle_id || bfVehicle.id;
    const canonicalImei = bfVehicle.imei || null;
    const canonicalPlate = bfVehicle.registration ? String(bfVehicle.registration).toUpperCase().trim() : null;

    if (isArchivedVehicle(bfVehicle, metaState)) {
      archived.push({ row: rowLabel, id: canonicalId, imei: canonicalImei });
      return;
    }

    const existingMeta = matchMeta(bfVehicle, {}, metaState);
    if (filterByUserDepots([mergeVehicleRecord({ bfVehicle, meta: existingMeta })], user).length === 0) {
      unauthorized.push({ row: rowLabel, id: canonicalId, imei: canonicalImei });
      return;
    }

    const { updates, skippedBatteryFlowFields } = pickNonBatteryFlowFields(row, bfVehicle, { skipEmpty: true });
    skippedBatteryFlowFields.forEach((f) => skippedBatteryFlowFieldsSet.add(f));

    const { changes, changedUpdates } = computeFieldDiff(updates, existingMeta);
    if (Object.keys(changedUpdates).length === 0) {
      unchangedCount += 1;
      return;
    }

    preview.push({
      row: rowLabel,
      id: canonicalId,
      imei: canonicalImei,
      plate: canonicalPlate,
      changes,
      skippedBatteryFlowFields,
    });

    ops.push({
      updateOne: {
        filter: { vehicleId: canonicalId },
        update: {
          $set: {
            vehicleId: canonicalId,
            ...(canonicalImei ? { deviceId: canonicalImei } : {}),
            ...(canonicalPlate ? { plate: canonicalPlate } : {}),
            ...changedUpdates,
            archived: false,
          },
        },
        upsert: true,
      },
    });
  });

  return {
    ops,
    preview,
    unmatched,
    unauthorized,
    archived,
    skippedBatteryFlowFields: [...skippedBatteryFlowFieldsSet],
    summary: {
      totalRows: rows.length,
      matchedCount,
      vehiclesToUpdateCount: ops.length,
      unchangedCount,
      unmatchedCount: unmatched.length,
      archivedCount: archived.length,
      unauthorizedCount: unauthorized.length,
    },
  };
};

// POST /api/vehicles/bulk/preview (Step 1: parse Excel/CSV/JSON and return per-vehicle diff without saving)
export const previewBulkUpdateVehicles = async (req, res) => {
  pruneExpiredPreviews();
  const rows = extractBulkRows(req);
  const prepared = await prepareBulkVehicleUpdates(rows, req.user);

  const previewId = randomUUID();
  const expiresAt = Date.now() + PREVIEW_TTL_MS;
  bulkPreviewStore.set(previewId, {
    userId: String(req.user._id),
    expiresAt,
    ...prepared,
  });

  res.cookie(BULK_PREVIEW_COOKIE, previewId, previewCookieOptions);
  res.json({
    success: true,
    previewId,
    expiresAt: new Date(expiresAt).toISOString(),
    summary: prepared.summary,
    preview: prepared.preview,
    skippedBatteryFlowFields: prepared.skippedBatteryFlowFields,
    archived: prepared.archived,
    unmatched: prepared.unmatched,
    unauthorized: prepared.unauthorized,
  });
};

// PATCH /api/vehicles/bulk (Step 2: confirm via { confirm: true } with 60m cookie or { previewId, confirm: true } OR direct Excel/CSV/JSON)
export const bulkUpdateVehicles = async (req, res) => {
  if (req.query?.preview === 'true') {
    return previewBulkUpdateVehicles(req, res);
  }

  const staged = consumeStagedPreview(req, res, BULK_PREVIEW_COOKIE);
  if (staged) {
    const { stagedPreviewId, entry } = staged;
    if (entry.ops.length > 0) {
      await VehicleMetadata.bulkWrite(entry.ops, { ordered: false });
    }
    bulkPreviewStore.delete(stagedPreviewId);
    res.clearCookie(BULK_PREVIEW_COOKIE, clearPreviewCookieOptions);

    return res.json({
      success: true,
      totalRows: entry.summary.totalRows,
      matchedCount: entry.summary.matchedCount,
      updatedCount: entry.ops.length,
      skippedNoChangesCount: entry.summary.unchangedCount,
      skippedBatteryFlowFields: entry.skippedBatteryFlowFields,
      archived: entry.archived,
      unmatched: entry.unmatched,
      unauthorized: entry.unauthorized,
    });
  }

  const rows = extractBulkRows(req);
  const prepared = await prepareBulkVehicleUpdates(rows, req.user);

  if (prepared.ops.length > 0) {
    await VehicleMetadata.bulkWrite(prepared.ops, { ordered: false });
  }

  return res.json({
    success: true,
    totalRows: prepared.summary.totalRows,
    matchedCount: prepared.summary.matchedCount,
    updatedCount: prepared.ops.length,
    skippedNoChangesCount: prepared.summary.unchangedCount,
    skippedBatteryFlowFields: prepared.skippedBatteryFlowFields,
    archived: prepared.archived,
    unmatched: prepared.unmatched,
    unauthorized: prepared.unauthorized,
  });
};

const extractSingleVehicleInput = (req, { canonicalId, canonicalImei, canonicalPlate }) => {
  if (!req.file?.buffer) {
    return { inputRow: req.body || {}, fromSpreadsheet: false };
  }

  const rows = parseVehicleSpreadsheet(req.file.buffer);
  if (rows.length === 0) {
    throw new ApiError(400, 'Uploaded spreadsheet has no data rows');
  }

  const imeiUpper = canonicalImei ? String(canonicalImei).trim().toUpperCase() : '';
  const plateUpper = canonicalPlate ? String(canonicalPlate).trim().toUpperCase() : '';

  const matched = rows.find((r) => {
    const rowImei = r.imei || r.deviceId ? String(r.imei || r.deviceId).trim().toUpperCase() : '';
    const rowId = r.vehicleId || r.id ? String(r.vehicleId || r.id).trim() : '';
    const rowPlate = r.plate ? String(r.plate).trim().toUpperCase() : '';
    return (
      (imeiUpper && rowImei === imeiUpper) ||
      (canonicalId && rowId === canonicalId) ||
      (plateUpper && rowPlate === plateUpper)
    );
  });

  if (matched) {
    return { inputRow: matched, fromSpreadsheet: true };
  }

  // Allow single-row spreadsheet without identifier columns for convenience
  const hasAnyIdentifierCol = rows.some((r) => r.imei || r.deviceId || r.vehicleId || r.id);
  if (!hasAnyIdentifierCol && rows.length === 1) {
    return { inputRow: rows[0], fromSpreadsheet: true };
  }

  throw new ApiError(400, 'No row in uploaded spreadsheet matches this vehicle (IMEI / vehicleId)');
};

// POST /api/vehicles/:vehicle/preview (Step 1: preview Excel/CSV or JSON diff for a single vehicle)
export const previewSingleVehicleUpdate = async (req, res) => {
  pruneExpiredPreviews();
  const { canonicalId, canonicalImei, canonicalPlate, bfVehicle, meta } = await resolveVehicleContext(
    req.params.vehicle,
    req.user
  );
  const { inputRow, fromSpreadsheet } = extractSingleVehicleInput(req, {
    canonicalId,
    canonicalImei,
    canonicalPlate,
  });
  const { updates, skippedBatteryFlowFields } = pickNonBatteryFlowFields(inputRow, bfVehicle, {
    skipEmpty: fromSpreadsheet,
  });

  if (Object.keys(updates).length === 0 && skippedBatteryFlowFields.length === 0) {
    throw new ApiError(400, 'No valid non-BatteryFlow metadata fields found to update');
  }

  const { changes, changedUpdates } = computeFieldDiff(updates, meta);
  const previewId = randomUUID();
  const expiresAt = Date.now() + PREVIEW_TTL_MS;

  bulkPreviewStore.set(previewId, {
    scope: 'single',
    vehicleId: canonicalId,
    userId: String(req.user._id),
    expiresAt,
    updates: changedUpdates,
    skippedBatteryFlowFields,
  });

  res.cookie(SINGLE_PREVIEW_COOKIE, previewId, previewCookieOptions);
  res.json({
    success: true,
    previewId,
    expiresAt: new Date(expiresAt).toISOString(),
    vehicle: { id: canonicalId, imei: canonicalImei, plate: canonicalPlate },
    changesCount: Object.keys(changes).length,
    changes,
    skippedBatteryFlowFields,
  });
};

// PATCH /api/vehicles/:vehicle (Step 2: confirm { confirm: true } with 60m cookie or { previewId, confirm: true } OR direct Excel/CSV/JSON)
export const updateVehicle = async (req, res) => {
  if (req.query?.preview === 'true') {
    return previewSingleVehicleUpdate(req, res);
  }

  const { canonicalId, canonicalImei, canonicalPlate, bfVehicle } = await resolveVehicleContext(
    req.params.vehicle,
    req.user
  );

  let updates;
  let skippedBatteryFlowFields = [];

  const staged = consumeStagedPreview(req, res, SINGLE_PREVIEW_COOKIE);
  if (staged) {
    const { stagedPreviewId, entry } = staged;
    if (entry.vehicleId !== canonicalId) {
      throw new ApiError(400, 'Preview session does not match this vehicle');
    }
    updates = entry.updates || {};
    skippedBatteryFlowFields = entry.skippedBatteryFlowFields || [];
    bulkPreviewStore.delete(stagedPreviewId);
    res.clearCookie(SINGLE_PREVIEW_COOKIE, clearPreviewCookieOptions);
  } else {
    const { inputRow, fromSpreadsheet } = extractSingleVehicleInput(req, {
      canonicalId,
      canonicalImei,
      canonicalPlate,
    });
    const picked = pickNonBatteryFlowFields(inputRow, bfVehicle, { skipEmpty: fromSpreadsheet });
    updates = picked.updates;
    skippedBatteryFlowFields = picked.skippedBatteryFlowFields;

    if (Object.keys(updates).length === 0 && skippedBatteryFlowFields.length === 0) {
      throw new ApiError(400, 'No valid non-BatteryFlow metadata fields provided to update');
    }
  }

  const doc = await VehicleMetadata.findOneAndUpdate(
    { vehicleId: canonicalId },
    {
      $set: {
        vehicleId: canonicalId,
        ...(canonicalImei ? { deviceId: canonicalImei } : {}),
        ...(canonicalPlate ? { plate: canonicalPlate } : {}),
        ...updates,
        archived: false,
      },
    },
    { upsert: true, new: true, runValidators: true }
  ).lean();

  res.json({
    success: true,
    updatedFields: Object.keys(updates),
    skippedBatteryFlowFields,
    data: mergeVehicleRecord({ bfVehicle, meta: doc }),
  });
};

const baseUrl = process.env.BATTERYFLOW_BASE_URL || 'https://mobility.batteryflow.io/api/external/v1';
const apiKey = process.env.BATTERYFLOW_API_KEY || process.env.API_SECRET_KEY;

export const batteryFlowConfig = {
  baseUrl: baseUrl.replace(/\/+$/, ''),
  apiKey,
  timeoutMs: Number(process.env.BATTERYFLOW_TIMEOUT_MS || 8000),
};

export function assertBatteryFlowConfig() {
  if (!batteryFlowConfig.apiKey) {
    throw new Error('Missing BATTERYFLOW_API_KEY (or BATTERYFLOW_API_SECRET) in environment');
  }
  if (!/^https:\/\//i.test(batteryFlowConfig.baseUrl)) {
    throw new Error('BATTERYFLOW_BASE_URL must use HTTPS');
  }
}

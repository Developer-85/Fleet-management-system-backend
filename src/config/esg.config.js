export const esgFactors = Object.freeze({
  dieselKmPerLiter: Number(process.env.ESG_DIESEL_KM_PER_LITER) || 15,
  dieselKgCo2PerLiter: Number(process.env.ESG_DIESEL_KG_CO2_PER_LITER) || 2.68,
  gridKgCo2PerKwh: Number(process.env.ESG_GRID_KG_CO2_PER_KWH) || 0.82,
  dieselCostPerLiter: Number(process.env.ESG_DIESEL_COST_PER_LITER) || 98,
  electricityCostPerKwh: Number(process.env.ESG_ELECTRICITY_COST_PER_KWH) || 9,
  treeKgCo2PerYear: Number(process.env.ESG_TREE_KG_CO2_PER_YEAR) || 22,
});

export function calculateEsgImpact(distanceKm, energyKwh) {
  const dieselSavedLiters = distanceKm == null ? null : distanceKm / esgFactors.dieselKmPerLiter;
  const co2AvoidedKg = distanceKm == null || energyKwh == null
    ? null
    : dieselSavedLiters * esgFactors.dieselKgCo2PerLiter - energyKwh * esgFactors.gridKgCo2PerKwh;
  const costSavingsInr = distanceKm == null || energyKwh == null
    ? null
    : dieselSavedLiters * esgFactors.dieselCostPerLiter - energyKwh * esgFactors.electricityCostPerKwh;

  return {
    dieselSavedLiters,
    co2AvoidedKg,
    costSavingsInr,
    treesEquivalent: co2AvoidedKg == null ? null : co2AvoidedKg / esgFactors.treeKgCo2PerYear,
  };
}

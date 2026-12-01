// Stored costs are rounded to 6 decimals (System Architecture — Lambda
// Collector Flow step 5; Data Model — Schema decisions).
export const round6 = (value: number): number => Math.round(value * 1e6) / 1e6;

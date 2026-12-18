export type Region = { id: string; name: string; provinces: string[] | null };

export const ALL_CANADA: Region = {
  id: "all",
  name: "All of Canada",
  provinces: null,
};

export const REGIONS: Region[] = [
  ALL_CANADA,
  { id: "bc", name: "B.C.", provinces: ["BC"] },
  { id: "prairies", name: "Prairies", provinces: ["AB", "SK", "MB"] },
  { id: "on", name: "Ontario", provinces: ["ON"] },
  { id: "qc", name: "Québec", provinces: ["QC"] },
  { id: "atlantic", name: "Atlantic", provinces: ["NB", "NS", "PE", "NL"] },
  { id: "north", name: "North", provinces: ["YT", "NT", "NU"] },
];

export const regionById = (id: string | null): Region =>
  REGIONS.find((region) => region.id === id) ?? ALL_CANADA;

export const regionOfProvince = (province: string): Region =>
  REGIONS.find((region) => region.provinces?.includes(province)) ?? ALL_CANADA;

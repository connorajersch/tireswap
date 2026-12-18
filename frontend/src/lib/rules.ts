/**
 * Provincial winter tire rules, checked December 2026. These are legal facts:
 * recheck the linked government pages before changing or extending them.
 */
export type ProvincialRule = {
  title: string;
  text: string;
  linkLabel: string;
  url: string;
};

const RULES: Record<string, ProvincialRule> = {
  QC: {
    title: "The law in Québec",
    text: "Cars registered in Québec need winter tires from December 1 to March 15, whatever the weather says.",
    linkLabel: "SAAQ winter tire rules",
    url: "https://saaq.gouv.qc.ca/en/road-safety/modes-transportation/automobile/maintenance-safety/winter-preparation",
  },
  BC: {
    title: "The rule in B.C.",
    text: "Most B.C. highways need winter tires from October 1 to April 30. On some, the rule ends March 31. Much of the South Coast is exempt.",
    linkLabel: "B.C. winter tire routes",
    url: "https://www2.gov.bc.ca/gov/content/transportation/driving-and-cycling/traveller-information/seasonal/winter-driving/winter-tire-and-chain-up-routes",
  },
};

export const ruleForProvince = (province: string | null): ProvincialRule | null =>
  (province && RULES[province]) || null;

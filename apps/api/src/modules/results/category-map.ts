/**
 * Maps the first 3 digits of a contest code to a human-readable category label.
 * Shared by ResultsService and ScanService to keep labels consistent.
 */
export const CATEGORY_MAP: Record<string, string> = {
  '003': 'Senator',
  '004': 'Governor',
  '005': 'Vice Governor',
  '006': 'Provincial Board',
  '007': 'House of Reps',
  '008': 'Mayor',
  '009': 'Vice Mayor',
  '010': 'Councilor',
  '011': 'Party List',
  '012': 'BARMM REGIONAL PARLIAMENT',
  '013': 'PARLIAMENTARY SECTORAL REPRESENTATIVE',
  '014': 'PARLIAMENTARY SECTORAL REPRESENTATIVE',
  '015': 'PARLIAMENTARY SECTORAL REPRESENTATIVE',
  '016': 'PARLIAMENTARY SECTORAL REPRESENTATIVE',
  '017': 'PARLIAMENTARY SECTORAL REPRESENTATIVE',
  '018': 'LEGISLATIVE DISTRICT REPRESENTATIVE',
};

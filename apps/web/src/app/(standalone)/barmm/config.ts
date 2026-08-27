export interface ContestConfig {
  contestCode: string;
  displayTitle: string;
}

export const CONTEST_CONFIG: Record<string, ContestConfig> = {
  'parliamentary-political-party': {
    contestCode: '01295000',
    displayTitle: 'BARMM Party Representative',
  },
  'sectoral-settler-communities': {
    contestCode: '01395000',
    displayTitle: 'Sectoral Representative for Settler Communities',
  },
  'sectoral-women': {
    contestCode: '01495000',
    displayTitle: 'Sectoral Representative for Women',
  },
  'sectoral-youth': {
    contestCode: '01595000',
    displayTitle: 'Sectoral Representative for Youth',
  },
  'sectoral-ulama': {
    contestCode: '01695000',
    displayTitle: 'Sectoral Representative for the Ulama',
  },
  'sectoral-traditional-leaders': {
    contestCode: '01795000',
    displayTitle: 'Sectoral Representative for the Traditional Leaders',
  },
};

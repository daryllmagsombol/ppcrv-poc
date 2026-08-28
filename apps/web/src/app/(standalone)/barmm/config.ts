export interface ContestConfig {
  contestCode: string;
  displayTitle: string;
}

export const CONTEST_CONFIG: Record<string, ContestConfig> = {
  'parliamentary-political-party': {
    contestCode: '01295000',
    displayTitle: 'BARMM Regional Parliamentary Political Party',
  },
  'sectoral-settler-communities': {
    contestCode: '01395000',
    displayTitle: 'Parliamentary Sectoral Representative for Settler Communities of BARMM',
  },
  'sectoral-women': {
    contestCode: '01495000',
    displayTitle: 'Parliamentary Sectoral Representative for Women of BARMM',
  },
  'sectoral-youth': {
    contestCode: '01595000',
    displayTitle: 'Parliamentary Sectoral Representative for Youth of BARMM',
  },
  'sectoral-ulama': {
    contestCode: '01695000',
    displayTitle: 'Parliamentary Sectoral Representative for The ULAMA of BARMM',
  },
  'sectoral-traditional-leaders': {
    contestCode: '01795000',
    displayTitle: 'Parliamentary Sectoral Representative for The Traditional Leaders of BARMM',
  },
};

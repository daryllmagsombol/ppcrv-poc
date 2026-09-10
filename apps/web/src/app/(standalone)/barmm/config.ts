export interface ContestConfig {
  contestCode: string;
  titleLine1: string;
  titleLine2: string;
}

export const CONTEST_CONFIG: Record<string, ContestConfig> = {
  'parliamentary-political-party': {
    contestCode: '01295000',
    titleLine1: 'PPCRV Unofficial Parallel Count for BARMM Parliamentary Elections',
    titleLine2: 'Political Parties',
  },
  'sectoral-settler-communities': {
    contestCode: '01395000',
    titleLine1: 'PPCRV Unofficial Parallel Count',
    titleLine2: 'Parliamentary Sectoral Representative for Settler Communities of BARMM',
  },
  'sectoral-women': {
    contestCode: '01495000',
    titleLine1: 'PPCRV Unofficial Parallel Count',
    titleLine2: 'Parliamentary Sectoral Representative for Women of BARMM',
  },
  'sectoral-youth': {
    contestCode: '01595000',
    titleLine1: 'PPCRV Unofficial Parallel Count',
    titleLine2: 'Parliamentary Sectoral Representative for Youth of BARMM',
  },
  'sectoral-ulama': {
    contestCode: '01695000',
    titleLine1: 'PPCRV Unofficial Parallel Count',
    titleLine2: 'Parliamentary Sectoral Representative for The ULAMA of BARMM',
  },
  'sectoral-traditional-leaders': {
    contestCode: '01795000',
    titleLine1: 'PPCRV Unofficial Parallel Count',
    titleLine2: 'Parliamentary Sectoral Representative for The Traditional Leaders of BARMM',
  },
};

import DedicatedContestPage from '../dedicated-contest-page';
import { CONTEST_CONFIG } from '../config';

const config = CONTEST_CONFIG['parliamentary-political-party'];

export default function Page() {
  return (
    <DedicatedContestPage
      contestCode={config.contestCode}
      titleLine1={config.titleLine1}
      titleLine2={config.titleLine2}
    />
  );
}

import DedicatedContestPage from '../dedicated-contest-page';
import { CONTEST_CONFIG } from '../config';

const config = CONTEST_CONFIG['parliamentary-political-party'];

export default function Page() {
  return (
    <DedicatedContestPage
      contestCode={config.contestCode}
      displayTitle={config.displayTitle}
    />
  );
}

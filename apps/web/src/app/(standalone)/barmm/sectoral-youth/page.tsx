import DedicatedContestPage from '../dedicated-contest-page';
import { CONTEST_CONFIG } from '../config';

const config = CONTEST_CONFIG['sectoral-youth'];

export default function Page() {
  return (
    <DedicatedContestPage
      contestCode={config.contestCode}
      displayTitle={config.displayTitle}
    />
  );
}

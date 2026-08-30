import DedicatedContestPage from '../dedicated-contest-page';
import { CONTEST_CONFIG } from '../config';

const config = CONTEST_CONFIG['sectoral-settler-communities'];

export default function Page() {
  return (
    <DedicatedContestPage
      contestCode={config.contestCode}
      displayTitle={config.displayTitle}
    />
  );
}

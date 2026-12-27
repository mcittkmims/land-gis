import type { FailureKind } from '../failures';
import { DailyLimit, TimeUp } from './scenes/Calendar';
import { BrowserCheck, ExpiredTicket, SearchCooldown } from './scenes/Documents';
import { CrossedTools, NoSignal, Unplugged } from './scenes/Equipment';
import { Fork, PaperMap, PropertySign, Survey, WarningTriangle } from './scenes/Routes';

const scenes = {
  verification: BrowserCheck,
  session: ExpiredTicket,
  rate: SearchCooldown,
  capacity: DailyLimit,
  unavailable: Unplugged,
  maintenance: CrossedTools,
  offline: NoSignal,
  timeout: TimeUp,
  removed: PropertySign,
  missing: Fork,
  unexpected: WarningTriangle,
  search: Survey,
  map: PaperMap,
} satisfies Record<FailureKind, () => React.ReactElement>;

export function ErrorLandscape({ kind }: { kind: FailureKind }) {
  const Scene = scenes[kind];
  return (
    <svg className="error-landscape" viewBox="0 0 520 236" aria-hidden="true">
      <ellipse className="illustration-shadow" cx="260" cy="205" rx="139" ry="9" />
      <Scene />
    </svg>
  );
}

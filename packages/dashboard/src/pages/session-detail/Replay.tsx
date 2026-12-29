import type { EventData } from '../../api';
import { Icon } from '../../components/icons';
import { Button, Choice, Panel } from '../../components/ui';
import { kindOf } from './utils';
import type { Replay } from './useReplay';

/** Where an action sits on the track, as a share of its width. */
const place = (position: number, total: number) => `${((position - 1) / (total - 1)) * 100}%`;

/** The recording again, one step after the other. Nothing runs. */
export function ReplayPanel({
  replay,
  events,
  forking,
  onFork,
}: {
  replay: Replay;
  events: EventData[];
  forking: boolean;
  onFork: (index: number) => void;
}) {
  const { shown, playing, marks } = replay;
  const total = events.length;
  const now = events[Math.min(shown, total) - 1];
  const time = new Date(now.timestamp).toLocaleTimeString();
  const stopped = events.flatMap((e, i) => (kindOf(e.type).tone === 'bad' ? [i + 1] : []));

  return (
    <Panel title="Replay" aside={<Button onClick={replay.toggle}>Close</Button>}>
      <div className="space-y-5 p-5">
        <div>
          <div className="flex items-baseline justify-between gap-3 pb-2 text-sm tabular-nums">
            <span className="font-medium text-hawk-text">
              Step {shown} of {total}
            </span>
            <span className="text-hawk-text2">{time}</span>
          </div>
          <input
            type="range"
            min={1}
            max={total}
            value={shown}
            aria-label="Position in the session"
            aria-valuetext={`Step ${shown} of ${total}, ${kindOf(now.type).label}, ${time}`}
            onChange={(e) => replay.seek(Number(e.target.value))}
            className="block w-full"
          />
          {(stopped.length > 0 || marks.size > 0) && (
            <>
              {/* The thumb is 20 px wide: its centre stops 10 px before each end. */}
              <div className="relative mx-2.5 mt-1.5 h-2.5" aria-hidden="true">
                {stopped.map((at) => (
                  <span
                    key={`stopped-${at}`}
                    className="absolute h-2.5 w-1 -translate-x-1/2 rounded-full bg-(--sign-bad)"
                    style={{ left: place(at, total) }}
                  />
                ))}
                {[...marks].map((at) => (
                  <span
                    key={`mark-${at}`}
                    className="absolute h-2.5 w-2.5 -translate-x-1/2 rounded-full border-2 border-hawk-text bg-hawk-surface"
                    style={{ left: place(at, total) }}
                  />
                ))}
              </div>
              <p className="mt-2 text-xs text-hawk-text2">
                {[
                  stopped.length > 0 && `Bars: blocked or failed (${stopped.length})`,
                  marks.size > 0 && `Circles: replay pauses here (${marks.size})`,
                ]
                  .filter(Boolean)
                  .join('. ')}
                .
              </p>
            </>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button
            aria-label="Previous step"
            disabled={shown <= 1}
            onClick={() => replay.seek(shown - 1)}
            className="w-10 px-0"
          >
            <Icon name="back" className="h-4 w-4" />
          </Button>
          <Button look="primary" onClick={replay.play} className="min-w-24 gap-1.5">
            <Icon name={playing ? 'pause' : 'play'} className="h-4 w-4" />
            {playing ? 'Pause' : 'Play'}
          </Button>
          <Button
            aria-label="Next step"
            disabled={shown >= total}
            onClick={() => replay.seek(shown + 1)}
            className="w-10 px-0"
          >
            <Icon name="chevron" className="h-4 w-4" />
          </Button>
          <Choice
            label="Speed"
            value={replay.speed}
            onChange={replay.setSpeed}
            options={[1, 2, 5, 10].map((value) => ({ value, label: `${value}×` }))}
          />
          <span className="flex flex-wrap gap-2 sm:ml-auto">
            <Button aria-pressed={marks.has(shown)} onClick={replay.mark}>
              {marks.has(shown) ? 'Do not pause here' : 'Pause here'}
            </Button>
            <Button disabled={forking} onClick={() => onFork(shown - 1)}>
              {forking ? 'Copying…' : 'Copy up to here'}
            </Button>
          </span>
        </div>
        <p className="text-sm text-hawk-text2">
          This plays the recording. Nothing runs again, and no file changes. “Copy up to here” makes
          a second recording that stops at this step: it does not start an agent.
          <span className="hidden sm:inline">
            {' '}
            Keyboard: arrows to step, Space to play, B to pause at this step.
          </span>
        </p>
      </div>
    </Panel>
  );
}

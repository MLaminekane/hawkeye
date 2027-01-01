import { Link } from 'react-router-dom';
import { Command, Failure, Fold, Loading, Panel } from '../../components/ui';
import { manage, type CommandPlace } from '../../manage';
import { useLoad } from '../../state';

export function Terminal() {
  const { data, error, reload } = useLoad(manage.commands, '', false);
  if (error) return <Failure message={error} onRetry={() => void reload()} />;
  return (
    <Panel title="What still needs a terminal">
      {data ? <Commands list={data} /> : <Loading />}
    </Panel>
  );
}

export function Commands({ list }: { list: CommandPlace[] }) {
  const stays = list.filter((c) => c.why);
  const here = list.filter((c) => c.page);
  return (
    <>
      <ul>
        {stays.map(({ command, what, why }) => (
          <li key={command} className="row space-y-1.5 px-5 py-3 text-sm">
            <p className="font-medium text-hawk-text">{what}</p>
            <p className="text-hawk-text2">{why}</p>
            <Command>{`hawkeye ${command}`}</Command>
          </li>
        ))}
      </ul>
      <Fold title="Commands that have a page" aside={here.length}>
        <ul className="grid gap-x-6 gap-y-1.5 px-5 pb-4 text-sm sm:grid-cols-2">
          {here.map(({ command, what, page }) => (
            <li key={command}>
              <Link to={page!} className="link">
                {what}
              </Link>{' '}
              <code className="font-mono text-xs text-hawk-text2">{command}</code>
            </li>
          ))}
        </ul>
      </Fold>
    </>
  );
}

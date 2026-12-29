import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, type ClosedApproval } from '../../api';
import { Icon, Sign } from '../../components/icons';
import { Request } from '../../components/Request';
import { Choice, Code, Empty, Facts, Failure, Head, Loading, Panel } from '../../components/ui';
import { blast, count, moment, plain } from '../../protection';
import { useLoad } from '../../state';
import { ending, sortRequests, type Order } from './order';

export function ApprovalsPage() {
  const { data, error, reload } = useLoad(api.approvals);
  const [order, setOrder] = useState<Order>('urgent');
  const pending = useMemo(() => sortRequests(data?.pending ?? [], order), [data, order]);
  return (
    <>
      <Head title="Approvals">
        An agent asked for something that needs a person. Without an answer, the action is refused.
      </Head>
      {error && <Failure message={error} onRetry={() => void reload()} />}
      {!data && !error && (
        <Panel title="Waiting">
          <Loading lines={5} />
        </Panel>
      )}
      {data && (
        <>
          <Panel
            title={`Waiting (${pending.length})`}
            aside={
              pending.length > 1 && (
                <Choice
                  label="Order"
                  value={order}
                  options={[
                    { value: 'urgent', label: 'Ends first' },
                    { value: 'risk', label: 'Highest risk' },
                    { value: 'new', label: 'Latest' },
                  ]}
                  onChange={setOrder}
                />
              )
            }
          >
            {data.from === 'team' && (
              <p className="border-b border-hawk-border-subtle px-5 py-2.5 text-sm text-hawk-text">
                The policy only accepts answers given on the team server.
              </p>
            )}
            {pending.length === 0 ? (
              <Empty title="Nothing to approve">
                Risky actions will appear here before they run. To see a decision without running
                anything: <Code>hawkeye policy test -- cat ~/.ssh/id_rsa</Code>
              </Empty>
            ) : (
              pending.map((item, i) => <Request key={item.id} item={item} open={i === 0} />)
            )}
          </Panel>
          <History list={data.closed} />
          <p className="text-xs leading-5 text-hawk-text2">
            {data.approvers.length > 0
              ? `${count(data.approvers.length, 'person', 'people')} can answer for infrastructure: ${data.approvers.join(', ')}.`
              : 'Anybody signed in as an operator can answer. Register people with hawkeye approvers add.'}{' '}
            Answers can also be given in a terminal and on Slack. Teams and a phone application do
            not exist yet.
          </p>
        </>
      )}
    </>
  );
}

function History({ list }: { list: ClosedApproval[] }) {
  return (
    <Panel title="Answered before">
      {list.length === 0 && (
        <Empty title="No answer yet">Who answered, when and why is kept here.</Empty>
      )}
      {list.map((item) => {
        const { tone, label } = ending(item);
        return (
          <details key={item.id} className="row">
            <summary className="flex cursor-pointer items-start gap-3 px-5 py-3 transition-colors hover:bg-hawk-surface2/60 focus-visible:-outline-offset-3">
              <Sign tone={tone} className="mt-0.5 h-[1.125rem] w-[1.125rem]" />
              <span className="min-w-0 flex-1">
                <span className="block truncate font-mono text-[0.8125rem] leading-5 text-hawk-text">
                  {item.action}
                </span>
                <span className="block truncate text-[0.8125rem] leading-5 text-hawk-text2">
                  <span className="font-medium text-hawk-text">{label}</span>{' '}
                  {item.decidedBy ? `${item.decidedBy}. ` : ''}
                  {plain(item.answer ?? item.reason)}
                </span>
              </span>
              <span className="whitespace-nowrap text-xs leading-5 text-hawk-text3">
                {moment(item.decidedAt ?? item.created)}
              </span>
              <Icon name="chevron" className="chevron mt-0.5 h-4 w-4 text-hawk-text3" />
            </summary>
            <div className="space-y-4 px-5 pb-5 pl-[3.125rem]">
              <Facts
                rows={[
                  ['Asked', `${moment(item.created)}, by ${item.agent}`],
                  ['It said', item.detail?.intent],
                  ['Effect', blast(item.detail)?.line],
                  ['Held because', plain(item.reason)],
                  ['Answered by', item.decidedBy ?? 'Nobody'],
                  ['Answer', item.answer],
                ]}
              />
              {item.entry !== null && (
                <Link to={`/journal?event=${item.entry}`} className="link">
                  Proof: entry {item.entry} of the journal
                </Link>
              )}
            </div>
          </details>
        );
      })}
    </Panel>
  );
}

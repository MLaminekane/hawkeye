/** First `hawkeye.yaml`, written by `hawkeye governor init`. */
export const POLICY_TEMPLATE = `# What AI agents may do to your infrastructure.
# This file has no effect until a person runs: hawkeye governor apply
version: 1

# observe: record what would have been asked or refused, block nothing. Start here.
# enforce: ask and refuse for real.
mode: observe

# Names of your clusters, accounts, projects, workspaces and hosts. * matches anything.
# The first environment is the most serious one. Add your account numbers: names can be chosen
# by anybody, numbers cannot.
environments:
  production: ['*prod*', '*prd*', '*live*']
  staging: ['*nonprod*', '*non-prod*', '*preprod*', '*pre-prod*', '*staging*', '*stg*']
  development: ['*dev*', '*test*', '*sandbox*', '*local*', 'minikube', 'kind-*', 'docker-desktop', 'orbstack']

# A place that matches nothing.
unmatchedEnvironment: production

# allow, approve (a person decides) or deny.
# destructive, exposure and unknown can never be "allow".
defaults:
  read: allow
  write: { production: approve, staging: allow, development: allow }
  destructive: approve
  exposure: approve
  unknown: approve

# The first rule that matches wins, before the defaults.
rules:
  - name: ordinary git pushes
    tools: [git]
    effects: [write]
    decision: allow
#  - name: nobody touches the main database
#    resources: ['db-instance/main', 'aws_db_instance.main']
#    effects: [destructive]
#    decision: deny

approvals:
  waitSeconds: 90 # no answer is a refusal
  validSeconds: 900 # an answer given later still counts, for the same exact command
  retryAfterSeconds: 600 # after a refusal, do not ask again
  delaySeconds: 0 # time to change your mind before a dangerous action starts
  twoPeople: [production] # dangerous actions, once two approvers are registered
  from: anywhere # team: the machine of the agent cannot answer, only the team server

# Limits by agent. Names come from \`hawkeye run --agent <name>\`.
# agents:
#   claude-code: { tools: [kubectl, terraform], environments: [staging, development], changesPerHour: 30 }

# required: an agent without \`hawkeye passport issue\` can only read.
# passports: optional

# All agents together.
# changesPerHour: 100

# For \`hawkeye admission\`, which only sees the Kubernetes user behind a request.
# admission:
#   agents: { 'system:serviceaccount:agents:*': deploy-bot }
#   ignore: [lea@example.com] # people who work without the governor

# For \`hawkeye run --contain\`: the system blocks everything else.
# contain:
#   hosts: ['*.anthropic.com', registry.npmjs.org, github.com, api.github.com]
#   unlisted: approve # or deny
#   uploadMB: 20 # to one host, during one run
#   unmetered: [api.anthropic.com]
#   codeOnlyTo: [api.anthropic.com/v1/messages] # the model: code goes nowhere else on this host
#   write: ['~/go'] # besides the project and the caches
#   secrets: ['~/work/keys'] # besides ~/.ssh, ~/.aws, ~/.kube and the like

# slack: { channel: '#ops', approvers: { U0123ABCD: lea } }
`;

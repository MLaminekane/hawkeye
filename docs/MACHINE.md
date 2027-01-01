# Watching the machine

The hooks check what agents ask. This part looks at the rest of the machine: programs, connections,
what starts by itself, logins, and the visitors of a website when its log is given.

It is not an antivirus and it is not an EDR. It has no list of known malware (macOS has one,
XProtect). It finds behaviours that are rarely innocent, explains them, and leaves the decision to a
person. Finding nothing does not prove that there is nothing.

## Start it

Nothing runs until you start it.

| You want                             | Do                                                                                                 |
| ------------------------------------ | -------------------------------------------------------------------------------------------------- |
| One look                             | "Look now" in **This machine**, or `hawkeye machine`                                               |
| A watch while a terminal stays open  | `hawkeye monitor`                                                                                  |
| A watch at each login, restarted     | `hawkeye service install`: it installs a service, so you decide                                    |
| No watch of the machine, only alerts | `"watchMachine": false` in `~/.hawkeye/policy.json`                                                |
| The visitors of a website            | `"webLogs": ["/var/log/nginx/access.log"]` in the same file                                        |
| A notification on the Mac            | the application, `hawkeye app install`: see [Notifications](DASHBOARD.md#notifications-on-the-mac) |
| An e-mail when something serious     | an address in `alerts`, in the same file: never one of a project                                   |

## What is read

Every ten seconds, without administrator rights. Programs and signatures every five minutes, and at
once for a new agent or a program that calls out for the first time. Startup files every minute, logins every two minutes.

| Source                | macOS                                                                             | Linux                                                | Not covered                                                              |
| --------------------- | --------------------------------------------------------------------------------- | ---------------------------------------------------- | ------------------------------------------------------------------------ |
| Programs              | `ps`, `lsof`: every user, real file for this account                              | `ps`, `/proc`                                        | what lives less than ten seconds                                         |
| Makers                | `codesign`, with the certificate chain verified                                   | not available                                        | what a signed program does, a file it may not read                       |
| Connections           | `lsof`: TCP of this account                                                       | `ss`: TCP of everybody, program of this account only | UDP, content, other accounts                                             |
| Startup               | LaunchAgents, LaunchDaemons, shell, crontab, SSH, hosts                           | systemd, cron, shell, SSH, hosts                     | the tasks of root and of other users                                     |
| SSH logins            | system log, only when Remote Login is on                                          | `journalctl`                                         | screen sharing, other services                                           |
| Website               | log in the common or combined format                                              | same                                                 | what the log does not say, the address behind a proxy                    |
| Applications          | servers and cached addresses of those built with web technology, every 15 minutes | same                                                 | browsers, native applications, the body of requests                      |
| Files of applications | macOS only: each application once, then again when it is updated, one at a time   | not available                                        | encrypted files, what a server turns on later, extensions, other folders |
| Privacy rights        | only with Full Disk Access                                                        | not available                                        | without it, who may record the screen is **not known**                   |

A source that fails says so. An empty answer is a failure, not a clean result.

## What it reports

| Rule                   | Severity | Limit                                                                                                                                                                                                    | When it is harmless                         |
| ---------------------- | -------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------- |
| `shell-network`        | critical | a shell holds a connection to another machine                                                                                                                                                            | a script that does it on purpose            |
| `login-after-failures` | critical | a login after 5 failures of the same address in 10 minutes                                                                                                                                               | a forgotten password                        |
| `web-leak`             | critical | "found" for a private file, with a size no other page has                                                                                                                                                | a site that answers yes to all              |
| `agent-launch`         | high     | an agent started by a package installation, or by a hidden program without a maker                                                                                                                       | an automation of yours                      |
| `program`              | high     | no known maker, unusual place, and it starts by itself or calls out                                                                                                                                      | a tool you built                            |
| `service-shell`        | high     | nginx, Postgres, Redis and others start a shell, `curl` or `nc`                                                                                                                                          | a backup script of a database               |
| `temp-network`         | high     | a program in `/tmp` is connected outside                                                                                                                                                                 | an installer                                |
| `internal-scan`        | high     | 15 machines of the local network on one port                                                                                                                                                             | backup, monitoring                          |
| `tracker-data`         | high     | a cached request shows a title, a conversation address or an e-mail sent to a known tracker. Medium when its name is not hidden                                                                          | an extension did it                         |
| `hidden-tracker`       | medium   | a name of the maker is an alias (CNAME) of a known tracker                                                                                                                                               | fraud detection named in the privacy policy |
| `app-update`           | high     | an update adds a file that cannot be read, another signature, or code that identifies the machine together with a hidden tracker. Medium for one of the last two or a known company, low for a new right | a new feature, a protection against copies  |
| `new-port`             | low      | a new program accepts connections. High for a shell or `nc`                                                                                                                                              | a development server                        |
| `startup-change`       | medium   | a new or changed startup file. High for `authorized_keys`                                                                                                                                                | an installation, an update                  |
| `many-connections`     | medium   | 50 connections of one address                                                                                                                                                                            | a proxy, a company                          |
| `login-guess`          | medium   | 10 failures of one address in 10 minutes                                                                                                                                                                 | a program with an old password              |
| `web-scraping`         | medium   | 120 different pages in 5 minutes                                                                                                                                                                         | a search engine                             |
| `web-probe`            | medium   | 5 files that visitors never ask for                                                                                                                                                                      | every public site gets this                 |
| `web-attack`           | medium   | 3 requests written to attack                                                                                                                                                                             | a scanner you started                       |
| `web-guess`            | medium   | 20 refusals                                                                                                                                                                                              | a program with an old password              |

About zero-days: nobody can recognise a flaw that nobody knows. What can show is what comes after: a
server that opens a shell, a new startup file, a program that calls out. If nothing unusual follows,
nothing is reported.

## Applications that hide a tracker

A name such as `s-cdn.example.com` looks like a server of the maker and can lead to another company.
Hawkeye reads the servers that applications remember (Claude, Codex, VS Code and others built with
web technology), asks the DNS for their real name, and compares it with a short list of trackers.

- It says who receives, not that it is illegal or malicious. The maker may declare that company.
- Of a cached address it keeps the kind of data (title, conversation, e-mail), never the value. The
  answers in the cache are not read.
- **Not seen**: a tracker that is not in the list, a company behind an address instead of an alias,
  data passed on by the servers of the maker, the body of requests, what the cache no longer holds.
- **It does not block.** Only `hawkeye run --contain` does, for the programs of that session:
  `*.example.com` does not cover a hidden tracker. A person can allow it with its whole name.
- The question goes to the DNS server of this machine, which the application already asked.

## What applications contain

The monitor reads the files of the applications in `/Applications` and `~/Applications`, without
starting them: one at a time, with a low priority, two minutes after it starts. Each one is read again
when it changes, and compared with the version before. The report before is kept in `~/.hawkeye/apps/last`.

- It looks for files that cannot be read, rights, code that identifies the machine, and the companies
  of the list, also behind another name.
- Only names of the maker, and names that say they collect, are asked to the DNS: 100 at most for one
  application. The DNS server of this machine sees them, also for an application you never open.
- The first reading only reports hidden names. There is no version before to compare with.
- A company named in the code is not proof that it is called. Advertising servers of Google are left
  out when the application contains Chromium, which holds that list itself.
- **Not seen**: what an encrypted file does, a name built while the program runs, what a server turns
  on later in code that was already there.

## What a person can answer

- **It is dealt with**: closes this one. A new occurrence opens it again.
- **I know this**: hides exactly this program or address, for 90 days. Nothing else of the same rule.
- **Pause**: `SIGSTOP`, after checking that the number still belongs to the same program. Nothing is
  ended or deleted, and "Let it go on" takes it back. Only for programs of the same account.
- **Freeze changes**: stops the agents, as on every page.

Hawkeye never pauses, ends, deletes or blocks anything here by itself. Each answer is in the journal
with its author. An agent cannot give one.

## When nobody watched

The monitor writes the time of each reading. After a hole of more than a minute, the page shows it. If
the monitor was off, the journal keeps it too. The time when the computer slept is counted apart.

## What more rights would bring

None of these is asked today, and each one is a decision of its own.

| Right                                              | Would bring                                                  | Costs                                            |
| -------------------------------------------------- | ------------------------------------------------------------ | ------------------------------------------------ |
| Full Disk Access for the program that runs Hawkeye | who may record the screen, read the keyboard                 | Hawkeye can then read every file                 |
| Administrator                                      | connections and startup tasks of every account               | a fault of Hawkeye becomes a fault of the system |
| Endpoint Security, granted by Apple                | each program and file at the moment it is used               | a signed application, a review by Apple          |
| Network extension, granted by Apple                | each connection, also the short ones, and a way to refuse it | the same                                         |

## Try it

```bash
pnpm build
pnpm --filter hawkeye-ai test                  # written readings: attacks and ordinary use
node scripts/machine-watch/lab.mjs             # a harmless shell held by a local connection
node scripts/machine-watch/lab.mjs --quiet 20  # this machine as it is: false alarms, time of a reading
```

No malware is used anywhere.

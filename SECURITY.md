# Security

## Reporting a vulnerability

Report a vulnerability privately, through this repository's own private vulnerability reporting: open the repository's **Security** tab and choose **Report a vulnerability**. Please do not open a public issue or pull request for it, and do not send it by email.

Include what you can of:

- what an attacker can do, and who the attacker is (an app's author, an agent, a web page, another process on the computer);
- the package, file or command involved, and the commit you tested;
- the steps, a definition or a script that shows it, and what happened against what you expected;
- anything you know of a fix.

Every report is read. We aim to answer within seven days. A fix, and a notice of it, come before the details are made public, and we agree the timing with you.

## Versions covered

The latest state of the `main` branch. Nothing has been published to a package registry yet, so there are no released versions to cover.

## What is already known

Each package says what it defends against and what it does not. A report of something listed there as not defended against is still welcome when you can show it matters more than the text says, but read these first:

| Package | Sections |
| --- | --- |
| [`authoring`](packages/authoring/README.md) | [Who agrees to what](packages/authoring/README.md#who-agrees-to-what), [What is not defended against](packages/authoring/README.md#what-is-not-defended-against) |
| [`sandbox`](packages/sandbox/README.md) | [Threat model](packages/sandbox/README.md#threat-model), [What is guaranteed](packages/sandbox/README.md#what-is-guaranteed), [Known limits](packages/sandbox/README.md#known-limits) |
| [`grants`](packages/grants/README.md) | [Enforcement rules](packages/grants/README.md#enforcement-rules), [Bounds](packages/grants/README.md#bounds), [Hosts must also](packages/grants/README.md#hosts-must-also) |
| [`host`](packages/host/README.md) | [Bounds](packages/host/README.md#bounds), [Known limits](packages/host/README.md#known-limits) |
| [`mcp`](packages/mcp/README.md) | [Guarantees](packages/mcp/README.md#guarantees), [Known limits](packages/mcp/README.md#known-limits) |
| [`web`](packages/web/README.md) | [Security rules this package holds itself to](packages/web/README.md#security-rules-this-package-holds-itself-to), [Known limits](packages/web/README.md#known-limits) |
| [`providers`](packages/providers/README.md) | [What every provider guarantees](packages/providers/README.md#what-every-provider-guarantees), [Limits](packages/providers/README.md#limits), [Known limits](packages/providers/README.md#known-limits) |
| [`cli`](packages/cli/README.md) | [Output and untrusted text](packages/cli/README.md#output-and-untrusted-text), [Known limits](packages/cli/README.md#known-limits) |
| [`view`](packages/view/README.md) | [Known limits](packages/view/README.md#known-limits) |

The reference providers are meant for trying apps out, not for production use, as the root README says.

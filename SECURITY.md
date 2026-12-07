# Security policy

## Reporting a vulnerability

Please report security problems privately, never in a public issue, pull request or discussion.

Use GitHub's private vulnerability reporting: open the repo's **Security** tab and choose **Report a
vulnerability**. Only the maintainer can read the report.

Please include what is affected, how to reproduce it, and what an attacker could do with it. The maintainer
replies as soon as they can. Once a fix is released, the advisory is published, crediting you unless you ask not to be named.

## Supported versions

Only the latest released version receives security fixes.

## Scope

The kit's scripts run in other people's repos and its CI runs pull requests from forks. Of most interest:

- a kit script that writes, deletes or runs something outside the repo it was started in;
- a way for a pull request to read a secret, gain write access, or change a release;
- a secret, private name or internal path committed to this repo.

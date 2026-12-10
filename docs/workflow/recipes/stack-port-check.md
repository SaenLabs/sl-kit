# Recipe: can a container reach the stack's ports on the host?

An example, optional: nothing in the kit runs it, and a repo whose tests never start a container that talks back to
the host skips it. It is a value for `commands.stackDoctor`, which `node .saen/stack-doctor.mjs --stack <n>` runs.

## The problem it finds

A stand-in container (a mail catcher, a fake API, a browser in a container) reaches the stack's ports through the
host: `host.docker.internal:<port>`. On some computers a firewall drops the traffic that crosses the docker bridge
to the host. The stack is up and the host reaches it, but the container's connection hangs until it times out, and
the test that started it looks flaky. The check tries each port from a throwaway container, takes a few seconds, and
names the port.

## The value

```json
{
  "commands": {
    "stackDoctor": "bash scripts/stack-port-check.sh {stack}"
  }
}
```

`node .saen/stack-doctor.mjs --stack 2` replaces `{stack}` with `2`, sets `SAEN_STACK_ID=2`, and runs the value with
`/bin/bash -c` in the repo's top folder. A non-zero exit is a finding: the doctor prints the last lines of the output.
The value is one line (a settings value cannot span lines), so the work is in a script your repo owns:

```bash
#!/bin/bash
# scripts/stack-port-check.sh <stack>: exits 1 when a container cannot reach a host port of this stack
set -u
stack="${1:?usage: stack-port-check.sh <stack>}"
image='IMAGE:TAG@sha256:DIGEST' # FILL IN: an image your repo pins by tag and digest, with bash and timeout
ports=("$((54300 + stack))" "$((54400 + stack))") # FILL IN: the host ports your stackUp publishes for this stack
docker run --rm --add-host=host.docker.internal:host-gateway "$image" bash -c '
  bad=0
  for p; do
    timeout 3 bash -c "exec 3<>/dev/tcp/host.docker.internal/$p" 2>/dev/null ||
      { echo "port $p: a container cannot reach it on the host (a firewall may drop container traffic)"; bad=1; }
  done
  exit $bad' _ "${ports[@]}"
```

Fill in two things before the first run:

- **The image.** Replace `IMAGE:TAG@sha256:DIGEST` with an image your repo already pins, by tag and by digest (the tag
  tells a person what it is, the digest is what runs, and a tag that moves cannot change the check). It needs `bash`
  and `timeout`: a Debian or Ubuntu based image has both, a small Alpine one often has neither. The script runs
  one `docker run --rm`; the container is gone when it ends.
- **The ports.** The two expressions are examples: list the host ports your `commands.stackUp` publishes for stack
  `$stack` (the ones a stand-in container will use).

## What each part does

- `--add-host=host.docker.internal:host-gateway` makes the name resolve to the host on Linux. Docker Desktop already
  knows the name; the flag does no harm there.
- `exec 3<>/dev/tcp/host.docker.internal/$p` is bash's own TCP connect, so the image needs no `nc` or `curl`.
- `timeout 3` ends a try after 3 seconds. A firewall that drops packets would otherwise leave the connect waiting for
  the system's timeout, which is minutes.
- For each blocked port the container prints `port <p>: a container cannot reach it on the host (a firewall may drop
  container traffic)`, the script exits 1, and the doctor reports it.

Run it with the stack up. A port that nothing listens on is refused at once, and is reported the same way.

## What to change when a port is blocked

Pick the one that fits your computer. The first two change how your containers are started, the third changes the
computer.

1. **Host networking for the stand-in containers**: start them with `--network host` (Linux). They share the host's
   network, so nothing crosses the bridge, and `localhost:<port>` is the stack.
2. **One fixed named network**: `docker network create <name>`, then start the stack's containers and the stand-ins
   with `--network <name>`. They reach each other by container name and never go through the host's firewall.
3. **Allow the docker bridge in the firewall**: let traffic from the bridge (`docker0`, or the `br-...` interface of a
   named network) reach the host, for example `sudo ufw allow in on docker0`. This is a change to the computer's
   firewall, so it is for the computer's owner to decide.

Run `node .saen/stack-doctor.mjs --stack <n>` again after the change; the script prints nothing and exits 0 when each
port was reached.

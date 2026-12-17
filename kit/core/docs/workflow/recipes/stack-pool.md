# Recipe: handing a repo's own stack pool to the broker (kit 1.9.2)

An example, optional: a repo that hands out no test stacks of its own skips it. The settings it names are in
`docs/workflow/settings.md`.

## The idea

The broker is the one allocator of test stacks: a repo that hands out its own (file leases, fixed stack lists) moves
them into the pool in one change, so two allocators never give one database to two runs. The example is a repo with
stacks t1 to t10 and a script that leases them through pid files.

## The value

```json
{
  "broker": {
    "stacks": {
      "min": 10,
      "names": ["t1", "t2", "t3", "t4", "t5", "t6", "t7", "t8", "t9", "t10"],
      "oldLeases": "~/.cache/test-stacks/{stack}/lease",
      "ports": 4
    },
    "ports": "20000-24095",
    "portBlock": 64,
    "shared": ["speech-gpu", "grammar", "models"]
  },
  "commands": {
    "stackUp": "bash scripts/test-stack.sh up {stack}",
    "stackDown": "bash scripts/test-stack.sh down {stack}",
    "stackReset": "bash scripts/test-stack.sh reset {stack}"
  }
}
```

## The steps, in one change

1. Set `broker.stacks.names` to `["t1", "t2", ..., "t10"]`, `broker.stacks.oldLeases` to the script's lease file
   (`~/.cache/<its folder>/{stack}/lease`), and `commands.stackUp`, `commands.stackDown` and `commands.stackReset` to
   the script's start, stop and reset of `{stack}` (start must succeed on a stack that is up). For the stacks past
   t10 (t11, t12, ...), set `broker.stacks.ports` and have the script read `SAEN_PORTS` for the new stack's ports
   instead of a fixed block, and record them under the stack's name (`SAEN_STACK_NAME`), since the run that holds
   the stack gets its own ports, not the stack's.
2. Run each command that needs a database as `node .saen/broker.mjs run --needs stack -- <command>`; it reads its stack
   from `SAEN_STACK_NAME` (t3), or `SAEN_STACK_ID` (3: the names are one prefix and its numbers from 1, so the number
   gives the name), instead of a list of its own (`--stacks t1,...`, `t8,t9,t10`). A run that needs N stacks at once
   (a full run on 8) adds `--stacks 8`: the pool gives it all 8 or none, so two such runs never hold half each, and it
   reads them from `SAEN_STACK_NAMES` (`t1,t2,...`) or `SAEN_STACK_IDS` (`1,2,...`), comma lists in the same order.
   While it waits, a run that asks for stacks after it waits behind it; n over a whole `broker.stacks.max` ends the
   run at once, and so does `--stacks` with no pool to take from. Inside a lease, `--stacks n` must be within the
   stacks the outer run took.
3. In the same change, remove the script's own lease and release commands (until its live lease files are gone, the
   broker refuses the runs that need a stack, and starts and stops no stack), and any fixed port or fixed address of a
   shared stack in the tests. While a run holds a named stack the broker writes that stack's lease file itself (owner
   `saen-broker`, the run's pid) where its folder is there, so a script of an older branch sees the stack held.
4. Set `broker.stacks.min` to the stacks to keep running (10 keeps t1 to t10 up; 0 lets idle ones stop).
5. Ports: run each command that serves something with `--ports block` (a whole block of `broker.portBlock` ports of
   `broker.ports`, 64 when not set) or `--ports <n>` (at most a block), and read `SAEN_PORTS` (a comma list) or
   `SAEN_PORT` (the first) instead of a fixed port. For example a dev server on 4321 moves to the first port, stand-in
   servers on 4801 and 4802 to the second and third, and browser shards that counted from a base of 5100, 20 a shard,
   take theirs from the same list; every run gets its own block, so two full runs never meet. Make `broker.ports`
   wide enough for the blocks that run at once (4096 ports hold 64 blocks of 64); the old numbers stay only as
   defaults for a run by hand, outside `broker.ports`.
6. A service that is one by design, such as a GPU speech, grammar or model server with limited memory on the card, is
   named in `broker.shared` (`["speech-gpu", "grammar", "models"]`): a run that needs it says `--needs speech-gpu` as
   before, but no run waits for it as a lock; the broker counts its users (`broker.mjs status`: `shared: speech-gpu 3
   users`; the `grant` and `end` events: `shared`).

## Stacks and browsers

A stack starts or stops only while no run is `--quiet docker` (a container start breaks page loads in every browser
on the machine), and a `--quiet docker` run does not start while a stack starts or stops; a free stack that is up is
still handed out, and the sweep starts one more only when none is free.

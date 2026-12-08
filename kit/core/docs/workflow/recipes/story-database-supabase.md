# Recipe: a database for each story on Supabase, copied from a template

An example, optional. Nothing in the kit loads it, and a repo that skips it works as before: with no
`commands.storyDbUp` the kit starts no database. Supabase is the example stack; the same shape fits any Postgres.

## The idea

A story whose tests need their own database does not need its own stack. The stack's Postgres holds one **template
database**, `story_base`: a copy of the stack's main database after its migrations. A story's database is made
from it with `CREATE DATABASE ... TEMPLATE`, a file copy that takes seconds and no extra container, and dropped when
the story finishes. It suits tests that talk to Postgres directly (migrations, RLS policies, functions). The stack's
own services (API, auth) keep using the main database.

## The two hooks

```json
{
  "commands": {
    "storyDbUp":
      "psql postgres://postgres:postgres@127.0.0.1:{port} -c 'CREATE DATABASE \"story_{story}\" TEMPLATE story_base'",
    "storyDbDown":
      "psql postgres://postgres:postgres@127.0.0.1:{port} -c 'DROP DATABASE IF EXISTS \"story_{story}\" WITH (FORCE)'"
  }
}
```

Copy both into `.saen/process.json`. They use `{story}` and `{port}` only; `run-ledger.mjs` fills them:

```bash
node .saen/run-ledger.mjs db-up --story 106.8 --port 54322   # creates database "story_106.8" from the template
npm test                                                       # your tests use that database name
node .saen/run-ledger.mjs finish --story 106.8                 # runs storyDbDown, among the story's other clean-up
```

- `{story}` is the story's id: letters, digits, `.`, `_` and `-`. `106.8` gives `story_106.8`, which Postgres only
  accepts quoted, so the name is always in double quotes. Postgres cuts a name at 63 bytes.
- `{port}` is the port of the stack's Postgres, the one you give `--port`. With pool stacks it is the held stack's
  port (see "Pool stacks").
- The hooks need `psql` on the path. The connection text holds the local Supabase stack's default password
  (`postgres`); change it for a stack with another one.
- `story_base` is flagged as a template, so the role `postgres` (which may create databases) can copy it.
- `db-up` runs the up hook once for a story (a second call says it is up already). `DROP DATABASE IF EXISTS` can run
  twice, and `WITH (FORCE)` ends a leftover connection to the story's database first (PostgreSQL 13 or later).

## Make the template once per stack

`CREATE DATABASE ... TEMPLATE postgres` fails on a running stack: Postgres refuses to copy a database that anything is
connected to (`source database "postgres" is being accessed by other users`), and the stack's services always are.
The script below makes the copy in a moment when nobody is. It runs once for each stack, after the stack's migrations
are applied and before a story uses it:

```bash
#!/bin/bash
# scripts/story-base.sh <postgres port>: makes or remakes story_base, a copy of the stack's main database
set -eu
port="${1:?usage: story-base.sh <postgres port>}"
export PGPASSWORD="${PGPASSWORD:-postgres}"
admin() { psql -h 127.0.0.1 -p "$port" -U supabase_admin -d template1 -v ON_ERROR_STOP=1 -q "$@"; }
# whatever happens below, the main database takes connections again
trap 'admin -c "ALTER DATABASE \"postgres\" WITH ALLOW_CONNECTIONS true"' EXIT
admin <<'SQL'
SELECT 'ALTER DATABASE "story_base" WITH IS_TEMPLATE false ALLOW_CONNECTIONS true'
  FROM pg_database WHERE datname = 'story_base' \gexec
ALTER DATABASE "postgres" WITH ALLOW_CONNECTIONS false;
DO $$ BEGIN
  PERFORM pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname IN ('postgres', 'story_base');
END $$;
DROP DATABASE IF EXISTS "story_base" WITH (FORCE);
CREATE DATABASE "story_base" TEMPLATE "postgres";
ALTER DATABASE "story_base" WITH IS_TEMPLATE true ALLOW_CONNECTIONS false;
SQL
```

What it does, in order: it connects to `template1` as the stack's admin role (`supabase_admin`, a superuser); stops
new connections to the main database; ends the existing ones (the stack's services reconnect on their own); drops an
old template; copies the main database; and locks the copy (`ALLOW_CONNECTIONS false`), so nobody can connect to it
and every later `CREATE DATABASE ... TEMPLATE story_base` works. The `trap` opens the main database again, even
when a step fails; a failed copy leaves no template, so run the script again.

- The template is the main database as it is: its migrations and its seed data, no test data.
- **Remake it whenever the migrations change** (and after any `stackReset` that rebuilds the main database), or a story
  database gets the old schema. Run the script again; it replaces the template.
- Tried on the Supabase Postgres image 17.6 alone (a container with the main database, the roles and the extensions of
  the local stack), not on a whole `supabase start` stack: try it on yours once by hand before you rely on it.

## Pool stacks

With `commands.stackUp` set, a run started with `--needs stack` takes a stack from the broker's pool, which starts one
with `commands.stackUp` when none is free, and the run sees its number as `SAEN_STACK_ID` (`node .saen/broker.mjs
status` lists the pool). Give each stack its template when it starts, and have it refuse to start outside a lease:

```json
{
  "commands": {
    "stackUp": "node .saen/require-lease.mjs && scripts/stack-up.sh {stack}"
  }
}
```

`node .saen/require-lease.mjs` is the first command of the value. It exits 2 with `require-lease: run it through the
broker: node .saen/broker.mjs run <flags> -- <command>` when `SAEN_LEASE` names no live lease, so `&&` stops
`stack-up.sh` before a container starts. The broker starts a stack with `SAEN_LEASE` set when a run takes it.

A stack that the broker starts ahead of a run, for one that waits, has `SAEN_STACK_ID` but no `SAEN_LEASE`, and the
value above would refuse it. A repo that lets the broker start stacks ahead of a run lets that start through, and
keeps refusing a hand start (which has neither variable):

```json
{
  "commands": {
    "stackUp":
      "[[ -n $SAEN_STACK_ID && -z $SAEN_LEASE ]] || node .saen/require-lease.mjs && scripts/stack-up.sh {stack}"
  }
}
```

`scripts/stack-up.sh` is yours. Its shape, with the ports and names your own:

```bash
#!/bin/bash
# scripts/stack-up.sh <stack>: starts stack <stack>, applies the migrations, makes the template
set -eu
stack="$1"
port=$((54300 + stack))
docker run -d --name "db-$stack" --label saen.stack=$SAEN_STACK_ID \
  -p "127.0.0.1:$port:5432" -e POSTGRES_PASSWORD=postgres IMAGE:TAG@sha256:DIGEST
# ... wait until it answers, apply your migrations to it ...
scripts/story-base.sh "$port"
```

- `SAEN_STACK_LEAN=1` reaches the script when `broker.stacks.lean` is on (it is by default): start only what the tests
  need. With the Supabase CLI that is `supabase start -x studio,imgproxy,mailpit,logflare,vector,edge-runtime`.
- **Labels count a container's CPU for rule 6.** Rule 6 reports a run that gains no CPU time, shows no progress and
  writes no output, and stops a `builder` or `nightly` run that stays so. Work done inside a container is the
  container's CPU, not the run's, so the broker also counts containers labelled `saen.lease=<lease>` or
  `saen.stack=<n>` of the stack the run holds. Put
  `--label saen.stack=$SAEN_STACK_ID` on each container of a stack, and `--label saen.lease=$SAEN_LEASE` on a container
  that a run starts itself:

  ```bash
  docker run --rm --label saen.lease=$SAEN_LEASE IMAGE:TAG@sha256:DIGEST <what the run needs>
  ```

- `supabase start` takes no label option (checked with `supabase start --help`, CLI 2.98): its containers are not
  counted. Start the database yourself as above (or give a compose file `labels:` with `saen.stack`) when rule 6
  should see the work inside it.
- Each stack has its own Postgres, so each has its own `story_base`, and a story's `--port` is the port of the
  stack that story's run holds: `node .saen/run-ledger.mjs db-up --story 106.8 --port $((54300 + SAEN_STACK_ID))`.

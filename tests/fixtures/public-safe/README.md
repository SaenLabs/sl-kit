# Public-safety fixtures

One file per rule of `scripts/check-public-safe.mjs`, plus `clean.txt`, which must pass.

These files are tracked, so the check reads them too. To keep the repo itself passing, every line that must fail
carries the marker `{{}}` in the middle of the text the rule looks for. The test removes every marker, writes the
result into a throwaway git repo and runs the check there. Each line with a marker must be reported; no other line
may be.

`private-name.txt` uses a made-up stand-in name. The real names are never written in this repo, in any form: the test
writes the stand-in to a names file outside the repo and points `PUBLIC_SAFE_NAMES_FILE` at it. Its markers only mark
the lines that must be reported (a marker splits the words, which the name rule joins again); the file passes in this
repo because the stand-in is on no names list.

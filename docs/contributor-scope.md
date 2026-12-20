# Contributor scope and separation of concerns

Rizzbase is separating concerns so each part can move without rebuilding or
retesting everything else. This page states what contributors can own and
what stays maintainer controlled. It is ready to work from now.

## Ready for contributors

1. SDK documentation template and the Go SDK documentation site inside the
   Go SDK repository as proof. Structure, examples, contribution guide and
   docs build workflow are open for pull requests.
2. After Go proof review, the same template rolls to Python, Ruby, React
   Native, Node and Rust SDK repositories.
3. Each SDK repository owns its source, tests, examples, changelog and
   documentation. The main SDKs page is an index linking outward.
4. Future documentation homes follow the pattern
   `go.sdk.rizzbase.tech` style hostnames, one hostname per SDK. No hostname
   is public until the maintainer approves the proof and sets up DNS.
5. Old guide URLs on the main website stay live or redirect. Search equity
   must not be thrown away during migration.

## Maintainer controlled

Engine and format decisions, SDK API approval, domain and deployment
ownership, Windows Studio split, release signing, Store submission, cloud
and billing, secrets, registry publishing and final merge approval stay
with Paul Adamu, founder and sole maintainer.

## Rules

Fork and pull request flow. Checks green before merge. Design parity with
the main website on phone and desktop. Honest limits stated plainly. No
registry tokens, no DNS access, no production credentials. Branch names use
`feat/`, `fix/`, `security/`, `perf/`, `docs/` or `chore/` prefixes, one
purpose per branch, short lived, deleted after landing.

## Workflow separation now live in this repository

Website changes run the Website workflow. Engine and SDK changes run the Go
engine workflow. Studio changes run the Windows installer workflow. Public
guide and brand changes no longer trigger a Windows installer build. Studio
still builds from the shared frontend source until the Studio repository
split, so shared frontend changes still trigger the installer build. That
last coupling ends with the split, which stays maintainer led.

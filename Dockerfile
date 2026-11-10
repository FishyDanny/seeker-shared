# Seeker — one container serving the API and the built dashboard from a single
# origin. Two dev servers behind a Vite proxy is a development arrangement, not
# a deployment.
#
# Debian slim rather than alpine, and pinned, as a
# deliberate convention: glibc means any future native dependency finds a
# manylinux wheel instead of forcing a source build on a Pi.

FROM node:22-slim AS dashboard-build
WORKDIR /build

# Lockfile first so a source-only change reuses the install layer. On a Pi that
# is the difference between a 10-second rebuild and a two-minute one.
COPY dashboard/package.json dashboard/package-lock.json ./
RUN npm ci

COPY dashboard/ ./
RUN npm run build


FROM node:22-slim AS runtime
WORKDIR /app

# Passed by deploy-pi.mjs (the git SHA) and reported by /api/health.
ARG SEEKER_VERSION=dev
ENV SEEKER_VERSION=$SEEKER_VERSION

# poppler-utils, for `pdftotext`.
#
# A resume is almost always a PDF, and asking somebody to retype a career they
# have already written down is the largest single reason setting this up feels
# like work. This is the standard extractor, it is about 1.5 MB, and the
# alternative was a PDF parser written here -- a great deal of surface for
# something that would be worse at it.
#
# `uploads.ts` reports its absence by name rather than returning empty text, so
# an image built without it says "this host has no PDF reader" instead of "that
# document says nothing", which are claims about different things.
RUN apt-get update \
 && apt-get install -y --no-install-recommends poppler-utils \
 && rm -rf /var/lib/apt/lists/*

# The Claude CLI, because this container spawns `make-application` (the role
# page's button) and the letter button, and both answer through Danny's
# subscription where config/seeker.json sets `claudeCli` for his profile
# (pipeline/src/ai/claude-cli.ts). The same pinned version as
# Dockerfile.pipeline, and the same rule: no token in the image. compose hands
# CLAUDE_CODE_OAUTH_TOKEN from .env to the environment. docs/claude-cli-route.md.
# 2.1.296 since 23 October 2026: `haiku` names Haiku 5.5 only from 2.1.293.
ARG CLAUDE_CODE_VERSION=2.1.296
RUN npm install -g "@anthropic-ai/claude-code@${CLAUDE_CODE_VERSION}" \
 && claude --version

# The server derives ROOT as server/src/../.. (profiles.ts) and reads
# profiles/, config/ and sync/ relative to it. This layout is therefore
# load-bearing: flattening it would make every endpoint return empty, which on
# a fresh deploy is indistinguishable from "no data yet" -- the one failure
# mode this app cannot show you.
COPY server/package.json server/package-lock.json ./server/

# No --omit=dev: the server runs through tsx, which is a devDependency. Omitting
# dev deps produces an image that builds cleanly and then cannot start.
RUN cd server && npm ci

COPY server/ ./server/
COPY profiles/ ./profiles/
COPY config/ ./config/
COPY schema/ ./schema/
# The two documents served at /docs. Missed until the tunnel went up: the join
# screen links to the getting-started guide, the guide is served from the
# checkout, and the checkout is not in this image -- so every friend clicking
# "Read the guide first" would have got a 404.
#
# The browser suite asserts that link resolves and could not catch this: it runs
# against a server started from the working tree, where docs/ is simply there.
# A packaging gap is invisible to every test that does not package.
COPY docs/ ./docs/
# The MCP server, which the app serves for download at /api/mcp/download.
# One file with no dependencies, so there is nothing to install -- but it has
# to be IN the image, or the Setup page offers a download that 404s.
COPY mcp/ ./mcp/
COPY --from=dashboard-build /build/dist ./dashboard/dist

# The pipeline, because the server SPAWNS it rather than reimplementing it.
#
# `pipeline-run.ts` runs `npx tsx src/<script>` in ROOT/pipeline for the answer
# bank, the contact verifier and the cover-letter renderer — CLAUDE.md's rule
# that a pipeline step is run, never reimplemented, is what keeps one parser of
# USER.md rather than two that disagree about somebody's work rights in front of
# them.
#
# Without this the whole apply panel returns `failed_to_read_apply_view` on this
# host, and it did: the panel was written on a workstation where ../pipeline
# happened to exist, and the container has always been missing it. It fails as a
# 500 on every apply endpoint, which is also the endpoint the autopilot posts its
# authorisations to.
#
# This image DOES drive a browser now, and that reverses what this comment used
# to say.
#
# The reason it gave — "an image that will never launch it" — was true while the
# only board sweeps were the nightly ones, which run in the pipeline image. It
# stopped being true when the scrapers were added to the table of steps the
# dashboard can run, which is what the "Find jobs for me" button spawns. On the
# live install that button could never work: Chromium was in the image anyway,
# the system libraries it needs were not, and Playwright's failure ends in a box
# of ASCII art whose last line is "}" — which is exactly what the person was
# shown, under a run that reported itself finished.
#
# So the browser is kept and the libraries it needs are installed beside it.
# That is the cheaper half: the 150 MB was already being carried, and only the
# apt packages were missing.
COPY pipeline/package.json pipeline/package-lock.json ./pipeline/
RUN cd pipeline && npm ci
# apt packages only — the browser itself is already here. `--with-deps` on the
# install would re-download it.
RUN cd pipeline && npx playwright install-deps chromium
COPY pipeline/ ./pipeline/

# sync/ is deliberately absent. It is a bind mount to a host directory outside
# the repo, so pipeline output survives an image rebuild. Until it has content
# the dashboard renders its honest empty states.

ENV PORT=8082
EXPOSE 8082

# Root, deliberately, and this reverses a change made earlier the same day.
# The app ran as `node` (uid 1000) for one deploy: config/ had been written by
# root, so session-secret was unreadable and the container crash-looped; and
# the pipeline image still writes the shared sync/ as root, so every directory
# it made overnight would have come back unwritable to the app. The two images
# must share a uid before either drops root, and the pipeline's Himalaya config
# is mounted under /root, so that is not this pass.

# WORKDIR is cosmetic here -- ROOT comes from import.meta.url, not cwd -- but it
# keeps `npm start` resolving the server's own scripts.
WORKDIR /app/server
CMD ["npm", "start"]

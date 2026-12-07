# AutoRater rating and status records

AutoRater generation defaults to `https://www.auto-rater-cat.com/rating-result`.
This endpoint returns the Combined label and its component ratings, and persists
the same record used by the website's iframe and compact status API. This prevents
a newly generated TUF vote from immediately appearing outdated due to a missing
website record. Existing validation, transaction boundaries and permissions stay
in place; failures preserve the previous TUF vote.

If `AUTORATER_API_URL` is explicitly configured, change it to
`https://www.auto-rater-cat.com` (no endpoint path), or remove it to use the default.
Custom API origins remain supported, but must provide the durable rating endpoint
for the status integration to work. The old standalone Railway API does not share
the website's saved records. TUF can roll out first and accept the existing
flat response. Once the producer sends the ordered `models` array, its entries
determine the component tiers and their order on each vote. The website owns the
model weights and Combined calculation. Stored votes, including the original
four-model results, can still be sent verbatim to the status endpoint.

The companion frontend queries
`GET /embed/tuf/{levelId}/status?rating={displayedVote}` on the website origin when
an AutoRater card opens; ordinary raters do not trigger status requests. Opening a
page never invokes generation. Missing pre-existing records count as outdated,
and unscanned warnings remain unknown until the analysis is generated. There is
no automatic bulk backfill or TUF database migration.

Validation: run `node node_modules/tsx/dist/cli.mjs --test
src/server/services/data/AutoraterService.test.ts src/misc/utils/data/autoraterResult.test.ts`.

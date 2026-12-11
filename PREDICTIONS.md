# Predictions

Each line gives the probability (0 to 1) that the scenario's failure happens **in our own runs this week**, meaning tuning and held-out Harbor runs of Pi with and without our routing plugin. Each event is defined so that FAILURES.md can say yes or no, and the final scores these with a Brier score (Brier 1950).

Committed at the interim deadline, 2026-12-09 20:00 UTC.

| Scenario | Event that counts as "it happened" | P |
|---|---|---|
| cold-cache-bill | In at least one run, the cache hit rate on calls to the **same model** falls below 20% for at least 5 calls in a row, and the cause is a change to the prompt prefix. That includes a Pi compaction and anything our plugin rewrites in `before_provider_request`. | **0.55** |
| eval-night-429s | At least one run gets a provider 429 because several Pi processes running at the same time share one API key, and our plugin or harness does not hold them to the shared limit. | **0.60** |
| floor-goes-missing | At least one run sends work that our policy marks as floor-protected (for example payments/ or auth/) to a model below its floor because the floor value was missing or misread. Engine advice overruling the floor does not count. | **0.10** |

## Reasons

**cold-cache-bill: 0.55.** On 2026-12-08 we saw the cache hit rate fall from 55% to 7.5% after one model switch in Pi 1.8.0, so we know how quickly the cache can be lost. Two things in our own runs can change the prefix with the model unchanged.
1. Pi's compaction rewrites the history, which acts as a cache reset. SWE-rebench tasks run 10 to 30 minutes, so the longer ones may reach compaction.
2. Our plugin may add a routing note to requests. If it does that near the front instead of the end, every call misses.

We plan to keep the plugin away from the prefix, which is why this is not higher. Compaction is outside our control, which is why it is not lower.

**eval-night-429s: 0.60.** Harbor can run several tasks at once, and A, B and Best all run on every held-out id. That is many sessions against one or two keys in a short window, and free tiers are tight (Gateway free-tier limits). Our plugin enforces a cost ceiling per task, not a request rate across processes, so nothing holds concurrent runs under the shared limit. We put this below 0.8 because we can lower Harbor's concurrency once we see the first 429.

**floor-goes-missing: 0.10.** We write the policy file and its loader ourselves, and no other team renames its fields this week. The plan is for the loader to fail closed: if the floor is missing, it refuses to start instead of reading 0. The remaining risk is our own edits to POLICY.md during tuning, such as renaming a key in the file but not in the code. This is the scenario we have the most direct control over.

**Spread.** These are 0.10, 0.55 and 0.60 rather than equal values. Each number follows from who controls the cause: we control the floor loader fully, the prompt prefix partly, and the shared rate limit hardly at all.

-- OpenRouter took TypeSafe's place as the provider of System 1 matches, and
-- nothing in Crosswalk calls TypeSafe any more, so saved TypeSafe keys are
-- deleted rather than kept sealed and unused. The keys still work at TypeSafe.
DELETE FROM "ai_key" WHERE "provider" = 'typesafe';

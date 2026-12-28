-- Undoes 018_proposed_event_daily_counts.sql. Needs DROP, which marah does not have: Alaa runs it.
-- To switch the totals off without it, marah runs: DELETE FROM event_rollup_state;
-- No event is lost: both tables are derived from events. The API then counts from events again, slowly.
SELECT DATABASE(), VERSION();
DROP TABLE event_daily_counts, event_rollup_state;

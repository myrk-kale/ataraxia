-- The Flow tab is gone: its diagrams, the prompt presets that made them, and nothing else. A diagram
-- drawn in a chat is an ordinary message and stays where it was written. Deleting the artifacts takes
-- them out of the search index through the triggers of 014.
DELETE FROM artifacts WHERE kind = 'flow';
DROP TABLE flow_presets;

-- A bounded scheduled R2 scan eventually visits every human-audio object (#937).
CREATE TABLE human_reading_cleanup_cursor (id INTEGER PRIMARY KEY CHECK(id=1), cursor TEXT);

/* What the modules of 008 to 017 need from each other. */
-- The list of points is only ever added to, but when two contacts become one it has to follow.
grant update (contact_id) on loyalty_moves to nexus_app;

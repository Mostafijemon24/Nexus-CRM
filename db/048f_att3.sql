/* What a check of support access and of groups in meetings found. */

/* One line for each address and each account. Before, the contacts of a second account were counted under the first one. place stays when the account goes, so two lines never become the same. */
alter table m2_steps add column place text not null default '';
update m2_steps set place = account_id::text where account_id is not null;
alter table m2_steps drop constraint m2_steps_visit_id_method_path_key, add unique (visit_id, place, method, path);

/* What was said in a group stays private, also when the group itself is gone and group_id is empty again. */
alter table vr_chat add column in_group boolean not null default false;
update vr_chat set in_group = true where group_id is not null;

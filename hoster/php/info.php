<?php
/* What is installed and which updates wait. Runs without the plugins and themes of the site, so it also answers when one of them is broken. */
require_once ABSPATH . 'wp-admin/includes/plugin.php';
require_once ABSPATH . 'wp-admin/includes/update.php';
if ( isset( $args[0] ) && 'fresh' === $args[0] ) { wp_version_check( array(), true ); delete_site_transient( 'update_plugins' ); wp_update_plugins(); delete_site_transient( 'update_themes' ); wp_update_themes(); }
$up = get_site_transient( 'update_plugins' ); $ut = get_site_transient( 'update_themes' ); $uc = get_site_transient( 'update_core' ); $on = (array) get_option( 'active_plugins', array() ); $plugins = array(); $themes = array(); $core = null;
foreach ( get_plugins() as $file => $p ) $plugins[] = array( 'slug' => strpos( $file, '/' ) ? dirname( $file ) : basename( $file, '.php' ), 'name' => wp_strip_all_tags( $p['Name'] ), 'version' => $p['Version'], 'on' => in_array( $file, $on, true ), 'update' => isset( $up->response[ $file ]->new_version ) ? $up->response[ $file ]->new_version : null );
foreach ( wp_get_themes() as $slug => $t ) $themes[] = array( 'slug' => (string) $slug, 'name' => wp_strip_all_tags( $t->get( 'Name' ) ), 'version' => (string) $t->get( 'Version' ), 'on' => get_option( 'stylesheet' ) === $slug, 'parent' => get_option( 'template' ) === $slug && get_option( 'stylesheet' ) !== $slug, 'update' => isset( $ut->response[ $slug ]['new_version'] ) ? $ut->response[ $slug ]['new_version'] : null );
if ( isset( $uc->updates ) ) foreach ( $uc->updates as $x ) if ( 'upgrade' === $x->response ) { $core = $x->current; break; }
global $wp_version;
$admins = array_map( function ( $u ) { return array( 'id' => $u->ID, 'login' => $u->user_login, 'email' => $u->user_email ); }, get_users( array( 'role' => 'administrator', 'number' => 50, 'orderby' => 'ID' ) ) );
echo "\n@@NEXUS@@" . wp_json_encode( array( 'version' => $wp_version, 'core' => $core, 'asked' => ! empty( $uc->updates ) ? (int) $uc->last_checked : 0, 'php' => PHP_VERSION, 'title' => wp_specialchars_decode( get_option( 'blogname' ), ENT_QUOTES ), 'locale' => get_locale(), 'hidden' => '0' === (string) get_option( 'blog_public' ), 'plugins' => $plugins, 'themes' => $themes, 'admins' => $admins ) ) . "@@END@@\n";

<?php
/*
Plugin Name: CRM connection
Description: Belongs to your hosting. It puts the forms and bookings of your CRM on this website, opens the admin area from the CRM, and sends the emails of this website.
Version: 1.0
License: GPLv2 or later
*/
if ( ! defined( 'ABSPATH' ) ) exit;

/* The code that shows forms, bookings and chat, the same as in the plugin Website Connect. */
add_action( 'wp_enqueue_scripts', function () {
	$src = getenv( 'NEXUS_SRC' );
	if ( $src && ! wp_script_is( 'website-connect' ) ) wp_enqueue_script( 'website-connect', $src, array(), null, array( 'in_footer' => true, 'strategy' => 'async' ) );
}, 20 );
add_action( 'init', function () {
	if ( ! shortcode_exists( 'crm_form' ) ) add_shortcode( 'crm_form', function ( $a ) { $a = shortcode_atts( array( 'id' => '' ), $a ); return '<div data-nexus-form="' . esc_attr( $a['id'] ) . '"></div>'; } );
	if ( ! shortcode_exists( 'crm_booking' ) ) add_shortcode( 'crm_booking', function ( $a ) { $a = shortcode_atts( array( 'id' => '' ), $a ); return '<div data-nexus-book="' . esc_attr( $a['id'] ) . '"></div>'; } );
}, 20 );

/* One login with a link that works once and for one minute. Only the fingerprint of the link is in the database. */
add_action( 'init', function () {
	$t = isset( $_GET['nexus_login'] ) ? $_GET['nexus_login'] : '';
	if ( ! is_string( $t ) || ! preg_match( '/^[a-f0-9]{64}$/', $t ) ) return;
	global $wpdb;
	nocache_headers();
	header( 'Referrer-Policy: no-referrer' );
	$row = (string) $wpdb->get_var( $wpdb->prepare( "SELECT option_value FROM {$wpdb->options} WHERE option_name = %s", '_nexus_login' ) );
	$p = explode( ':', $row );
	if ( 3 === count( $p ) && hash_equals( $p[0], hash( 'sha256', $t ) ) ) {
		$mine = 1 === (int) $wpdb->delete( $wpdb->options, array( 'option_name' => '_nexus_login', 'option_value' => $row ) );
		$user = get_user_by( 'id', (int) $p[2] );
		if ( $mine && time() < (int) $p[1] && $user && user_can( $user, 'manage_options' ) ) {
			wp_set_current_user( $user->ID );
			wp_set_auth_cookie( $user->ID, false, is_ssl() );
			do_action( 'wp_login', $user->user_login, $user );
			wp_safe_redirect( admin_url() );
			exit;
		}
	}
	wp_die( 'This link was used already or is too old. Open the admin area from your CRM again.', 'Login', array( 'response' => 403 ) );
}, 0 );

/* This server has no mail program of its own, so the emails of the website go out through the CRM. An SMTP plugin takes over when there is one. */
add_filter( 'pre_wp_mail', function ( $done, $m ) {
	$url = getenv( 'NEXUS_MAIL_URL' );
	if ( null !== $done || ! $url || has_action( 'phpmailer_init' ) ) return $done;
	$head = is_array( $m['headers'] ) ? implode( "\n", $m['headers'] ) : (string) $m['headers'];
	$reply = preg_match( '/^reply-to:\s*(.+)$/mi', $head, $x ) ? trim( $x[1] ) : '';
	$to = is_array( $m['to'] ) ? $m['to'] : explode( ',', (string) $m['to'] );
	$r = wp_remote_post( $url, array( 'timeout' => 15, 'headers' => array( 'content-type' => 'application/json', 'authorization' => 'Bearer ' . getenv( 'NEXUS_MAIL_KEY' ) ), 'body' => wp_json_encode( array( 'to' => array_values( array_map( 'trim', $to ) ), 'subject' => (string) $m['subject'], 'text' => (string) $m['message'], 'html' => (bool) preg_match( '#content-type:\s*text/html#i', $head ), 'reply' => $reply ) ) ) );
	$ok = ! is_wp_error( $r ) && 200 === wp_remote_retrieve_response_code( $r );
	if ( ! $ok ) do_action( 'wp_mail_failed', new WP_Error( 'wp_mail_failed', 'The CRM did not take this email' ) );
	return $ok;
}, 10, 2 );

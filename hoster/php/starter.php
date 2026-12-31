<?php
/* The first pages of a new website. The texts tell the owner what belongs there; nothing is invented about the business. */
$kind = $args[0]; $form = isset( $args[1] ) ? $args[1] : '-'; $book = isset( $args[2] ) ? $args[2] : '-';
$name = get_option( 'blogname' );
$h = function ( $s, $l = 2 ) { return "<!-- wp:heading {\"level\":$l} -->\n<h$l class=\"wp-block-heading\">" . esc_html( $s ) . "</h$l>\n<!-- /wp:heading -->\n\n"; };
$p = function ( $s ) { return "<!-- wp:paragraph -->\n<p>" . esc_html( $s ) . "</p>\n<!-- /wp:paragraph -->\n\n"; };
$b = function ( $s, $url ) { return "<!-- wp:buttons -->\n<div class=\"wp-block-buttons\"><!-- wp:button -->\n<div class=\"wp-block-button\"><a class=\"wp-block-button__link wp-element-button\" href=\"" . esc_url( $url ) . '">' . esc_html( $s ) . "</a></div>\n<!-- /wp:button --></div>\n<!-- /wp:buttons -->\n\n"; };
$c = function ( $s ) { return "<!-- wp:shortcode -->\n$s\n<!-- /wp:shortcode -->\n\n"; };
$cols = function ( $l ) use ( $h, $p ) { $o = "<!-- wp:columns -->\n<div class=\"wp-block-columns\">"; foreach ( $l as $x ) $o .= "<!-- wp:column -->\n<div class=\"wp-block-column\">" . $h( $x[0], 3 ) . $p( $x[1] ) . "</div>\n<!-- /wp:column -->\n"; return $o . "</div>\n<!-- /wp:columns -->\n\n"; };
$add = function ( $title, $slug, $html ) { $old = get_page_by_path( $slug ); return $old ? $old->ID : wp_insert_post( array( 'post_type' => 'page', 'post_status' => 'publish', 'post_title' => $title, 'post_name' => $slug, 'post_content' => $html, 'comment_status' => 'closed' ) ); };
foreach ( array( 'hello-world' => 'post', 'sample-page' => 'page' ) as $s => $t ) { $x = get_page_by_path( $s, OBJECT, $t ); if ( $x ) wp_delete_post( $x->ID, true ); }
$contact = $h( 'Write to us' ) . ( '-' !== $form ? $c( '[crm_form id="' . $form . '"]' ) : $p( 'Put your form here: make one in the CRM and add it to this page.' ) ) . ( '-' !== $book ? $h( 'Book a time' ) . $c( '[crm_booking id="' . $book . '"]' ) : '' );
if ( 'business' === $kind ) {
	$home = $add( 'Home', 'home', $h( $name, 1 ) . $p( 'Say in one sentence what you do and for whom.' ) . $b( 'Contact us', home_url( '/contact/' ) ) . $h( 'What we do' ) . $cols( array( array( 'First service', 'Describe it in two short sentences.' ), array( 'Second service', 'Describe it in two short sentences.' ), array( 'Third service', 'Describe it in two short sentences.' ) ) ) . $h( 'Why people choose us' ) . $p( 'Name what you do better than others. A real example says more than a promise.' ) );
	$add( 'About us', 'about', $p( 'Tell how your business began, who works here and what matters to you. A real photo of your team belongs on this page.' ) );
	$add( 'Services', 'services', $h( 'First service' ) . $p( 'What is included, how long it takes and what it costs.' ) . $h( 'Second service' ) . $p( 'What is included, how long it takes and what it costs.' ) );
	$add( 'Contact', 'contact', $contact );
} elseif ( 'landing' === $kind ) {
	$home = $add( 'Home', 'home', $h( $name, 1 ) . $p( 'Say in one sentence what people get here.' ) . $cols( array( array( 'First reason', 'One or two short sentences.' ), array( 'Second reason', 'One or two short sentences.' ) ) ) . $contact );
} elseif ( 'blog' === $kind ) {
	$home = 0; $add( 'About', 'about', $p( 'Tell your readers who writes here and what about.' ) ); $add( 'Contact', 'contact', $contact );
	wp_insert_post( array( 'post_type' => 'post', 'post_status' => 'draft', 'post_title' => 'My first article', 'post_content' => $p( 'Write your first article here and publish it.' ) ) );
} else $home = 0;
if ( $home ) { update_option( 'show_on_front', 'page' ); update_option( 'page_on_front', $home ); }
echo '@@DONE@@';

<?php
/*
Plugin Name: Move website
Description: Copies this website to your new hosting. It only reads, and changes nothing here. Delete the plugin when the move is done.
Version: 1.0
Requires at least: 5.0
Requires PHP: 7.2
License: GPLv2 or later
*/
if ( ! defined( 'ABSPATH' ) ) exit;
const NEXUS_MOVE_TO = '@@TO@@';
const NEXUS_MOVE_PART = 4194304;

add_action( 'admin_menu', function () { add_management_page( 'Move website', 'Move website', 'manage_options', 'nexus-move', 'nexus_move_page' ); } );
add_action( 'wp_ajax_nexus_move', function () {
	if ( ! current_user_can( 'manage_options' ) || ! check_ajax_referer( 'nexus_move', '_n', false ) ) wp_send_json_error( 'You may not do this.', 403 );
	@set_time_limit( 120 );
	try { wp_send_json_success( nexus_move_step( ! empty( $_POST['again'] ) ) ); } catch ( Exception $e ) { wp_send_json_error( $e->getMessage() ); }
} );
register_deactivation_hook( __FILE__, 'nexus_move_clean' );

/** The folder for the copy of the database. Its name cannot be guessed, and it is deleted at the end. */
function nexus_move_clean() {
	$s = get_option( 'nexus_move' );
	if ( is_array( $s ) && preg_match( '/^nexus-move-[a-f0-9]{32}$/', $s['dir'] ) ) { $d = WP_CONTENT_DIR . '/' . $s['dir']; foreach ( array( 'db.sql.txt', 'list.txt', 'index.php', '.htaccess' ) as $f ) @unlink( "$d/$f" ); @rmdir( $d ); }
	delete_option( 'nexus_move' );
}
function nexus_move_ask( $path, $body ) {
	$r = wp_remote_post( NEXUS_MOVE_TO . $path, array( 'timeout' => 90, 'headers' => array( 'content-type' => 'application/octet-stream' ), 'body' => $body ) );
	if ( is_wp_error( $r ) ) throw new Exception( 'The new hosting did not answer: ' . $r->get_error_message() );
	$j = json_decode( wp_remote_retrieve_body( $r ), true );
	if ( 200 !== wp_remote_retrieve_response_code( $r ) ) throw new Exception( isset( $j['error'] ) ? $j['error'] : 'The new hosting refused this.' );
	return $j;
}
/** Does a little work and says how far it is. Every step can be done again, so a broken connection does no harm. */
function nexus_move_step( $again ) {
	global $wpdb;
	if ( is_multisite() ) throw new Exception( 'A network of several websites (multisite) cannot be moved with this plugin.' );
	if ( $again ) nexus_move_clean();
	$s = get_option( 'nexus_move' );
	if ( ! is_array( $s ) ) {
		$s = array( 'dir' => 'nexus-move-' . bin2hex( random_bytes( 16 ) ), 'phase' => 'db', 't' => 0, 'row' => 0, 'at' => 0, 'pos' => 0, 'sent' => 0, 'total' => 0 );
		$d = WP_CONTENT_DIR . '/' . $s['dir'];
		if ( ! wp_mkdir_p( $d ) ) throw new Exception( 'The folder wp-content cannot be written to.' );
		file_put_contents( "$d/index.php", '<?php' ); file_put_contents( "$d/.htaccess", "Require all denied\nDeny from all\n" ); file_put_contents( "$d/db.sql.txt", '' ); file_put_contents( "$d/list.txt", '' );
		update_option( 'nexus_move', $s, false );
		return array( 'text' => 'Reading the database', 'done' => 1 );
	}
	$d = WP_CONTENT_DIR . '/' . $s['dir'];
	if ( 'db' === $s['phase'] ) {
		$tables = $wpdb->get_col( $wpdb->prepare( 'SHOW TABLES LIKE %s', $wpdb->esc_like( $wpdb->prefix ) . '%' ) );
		$f = fopen( "$d/db.sql.txt", 'c' ); if ( ! $f ) throw new Exception( 'The copy of the database cannot be written.' );
		ftruncate( $f, $s['at'] ); fseek( $f, $s['at'] ); $end = time() + 8;
		if ( ! $s['at'] ) fwrite( $f, "SET NAMES utf8mb4;\nSET FOREIGN_KEY_CHECKS=0;\nSET SQL_MODE='NO_AUTO_VALUE_ON_ZERO';\n" );
		while ( $s['t'] < count( $tables ) && time() < $end ) {
			$t = str_replace( '`', '', $tables[ $s['t'] ] );
			if ( ! $s['row'] ) { $c = $wpdb->get_row( "SHOW CREATE TABLE `$t`", ARRAY_N ); if ( ! $c || 0 !== stripos( $c[1], 'CREATE TABLE' ) ) { $s['t']++; continue; } fwrite( $f, "DROP TABLE IF EXISTS `$t`;\n{$c[1]};\n" ); }
			$keys = array(); foreach ( (array) $wpdb->get_results( "SHOW KEYS FROM `$t` WHERE Key_name = 'PRIMARY'" ) as $k ) $keys[] = '`' . $k->Column_name . '`';
			$rows = $wpdb->get_results( "SELECT * FROM `$t`" . ( $keys ? ' ORDER BY ' . implode( ',', $keys ) : '' ) . ' LIMIT 200 OFFSET ' . (int) $s['row'], ARRAY_N );
			if ( null === $rows ) throw new Exception( 'The database did not answer.' );
			foreach ( $rows as $r ) fwrite( $f, "INSERT INTO `$t` VALUES (" . implode( ',', array_map( 'nexus_move_value', $r ) ) . ");\n" );
			if ( count( $rows ) < 200 ) { $s['t']++; $s['row'] = 0; } else $s['row'] += 200;
		}
		if ( $s['t'] >= count( $tables ) ) { fwrite( $f, "SET FOREIGN_KEY_CHECKS=1;\n" ); $s['phase'] = 'list'; }
		$s['at'] = ftell( $f ); fclose( $f ); update_option( 'nexus_move', $s, false );
		return array( 'text' => 'Reading the database', 'done' => 2 + (int) ( 8 * $s['t'] / max( 1, count( $tables ) ) ) );
	}
	if ( 'list' === $s['phase'] ) {
		$l = fopen( "$d/list.txt", 'w' ); $n = 0; $z = filesize( "$d/db.sql.txt" ); fwrite( $l, wp_json_encode( array( 'db.sql', "$d/db.sql.txt", $z ) ) . "\n" ); $n += nexus_move_size( 'db.sql', $z );
		$skip = '#^(cache|upgrade|upgrade-temp-backup|nexus-move-[a-f0-9]+|ai1wm-backups|updraft|backups?|backup-.*|backups-dup-.*|wpvividbackups|wflogs|et-cache|litespeed|debug\.log|object-cache\.php|advanced-cache\.php|db\.php)(/|$)|(^|/)(\.git|\.svn|node_modules)(/|$)|\.(wpress|nxb)$#i';
		$it = new RecursiveIteratorIterator( new RecursiveCallbackFilterIterator( new RecursiveDirectoryIterator( WP_CONTENT_DIR, FilesystemIterator::SKIP_DOTS ), function ( $x ) use ( $skip ) { return ! $x->isLink() && ! preg_match( $skip, str_replace( '\\', '/', substr( $x->getPathname(), strlen( WP_CONTENT_DIR ) + 1 ) ) ); } ), RecursiveIteratorIterator::LEAVES_ONLY, RecursiveIteratorIterator::CATCH_GET_CHILD );
		foreach ( $it as $x ) {
			if ( ! $x->isFile() || ! $x->isReadable() || $x->getSize() > 2000000000 ) continue;
			$name = 'html/wp-content/' . str_replace( '\\', '/', substr( $x->getPathname(), strlen( WP_CONTENT_DIR ) + 1 ) ); $line = wp_json_encode( array( $name, $x->getPathname(), $x->getSize() ) );
			if ( $line ) { fwrite( $l, $line . "\n" ); $n += nexus_move_size( $name, $x->getSize() ); }
		}
		fclose( $l ); $s['phase'] = 'send'; $s['at'] = 0; $s['total'] = $n + 1024; update_option( 'nexus_move', $s, false );
		nexus_move_ask( '/start', wp_json_encode( array( 'total' => $s['total'], 'source' => home_url() ) ) );
		return array( 'text' => 'Sending the website', 'done' => 10 );
	}
	if ( 'send' === $s['phase'] ) {
		$out = ''; $l = fopen( "$d/list.txt", 'r' ); fseek( $l, $s['at'] ); $end = false;
		while ( strlen( $out ) < NEXUS_MOVE_PART ) {
			$line = fgets( $l ); if ( false === $line ) { $end = true; break; }
			list( $name, $path, $size ) = json_decode( $line, true );
			if ( ! $s['pos'] ) $out .= nexus_move_head( $name, $size );
			$want = min( $size - $s['pos'], NEXUS_MOVE_PART - min( NEXUS_MOVE_PART, strlen( $out ) ) );
			// A file that became shorter in the meantime is filled up, so that the rest stays in its place.
			if ( $want > 0 ) { $f = @fopen( $path, 'rb' ); $got = ''; if ( $f ) { fseek( $f, $s['pos'] ); while ( strlen( $got ) < $want && ! feof( $f ) ) { $b = fread( $f, $want - strlen( $got ) ); if ( false === $b || '' === $b ) break; $got .= $b; } fclose( $f ); } $out .= str_pad( $got, $want, "\0" ); $s['pos'] += $want; }
			if ( $s['pos'] < $size ) break;
			$out .= str_repeat( "\0", ( 512 - $size % 512 ) % 512 ); $s['at'] = ftell( $l ); $s['pos'] = 0;
		}
		fclose( $l ); if ( $end ) { $out .= str_repeat( "\0", 1024 ); $s['phase'] = 'end'; }
		nexus_move_ask( '/part?offset=' . $s['sent'], $out ); $s['sent'] += strlen( $out ); update_option( 'nexus_move', $s, false );
		return array( 'text' => 'Sending the website', 'done' => 10 + (int) ( 88 * $s['sent'] / max( 1, $s['total'] ) ) );
	}
	nexus_move_ask( '/done', '{}' ); nexus_move_clean();
	return array( 'text' => 'Everything was sent. Your new hosting now puts the website together. Look at it there, and change your domain only when everything is right.', 'done' => 100, 'end' => true );
}
function nexus_move_value( $v ) {
	global $wpdb; if ( null === $v ) return 'NULL'; if ( '' === $v ) return "''";
	return preg_match( '//u', $v ) && false === strpos( $v, "\0" ) ? "'" . mysqli_real_escape_string( $wpdb->dbh, $v ) . "'" : '0x' . bin2hex( $v );
}
function nexus_move_size( $name, $size ) { $n = 512 + $size + ( 512 - $size % 512 ) % 512; if ( strlen( $name ) > 99 ) { $k = strlen( $name ) + 1; $n += 512 + $k + ( 512 - $k % 512 ) % 512; } return $n; }
/** The head of a file in a tar archive. A long name goes in front as an entry of its own, as GNU tar does it. */
function nexus_move_head( $name, $size, $type = '0' ) {
	$long = ''; if ( strlen( $name ) > 99 && 'L' !== $type ) { $k = $name . "\0"; $long = nexus_move_head( '././@LongLink', strlen( $k ), 'L' ) . str_pad( $k, strlen( $k ) + ( 512 - strlen( $k ) % 512 ) % 512, "\0" ); $name = substr( $name, 0, 99 ); }
	$h = str_pad( $name, 100, "\0" ) . "0000644\0" . "0000000\0" . "0000000\0" . sprintf( "%011o\0", $size ) . sprintf( "%011o\0", 0 ) . '        ' . $type . str_repeat( "\0", 100 ) . "ustar  \0" . str_repeat( "\0", 247 ); $h = str_pad( $h, 512, "\0" );
	$sum = array_sum( unpack( 'C*', $h ) ); return $long . substr( $h, 0, 148 ) . sprintf( "%06o\0 ", $sum ) . substr( $h, 156 );
}
function nexus_move_page() {
	$nonce = wp_create_nonce( 'nexus_move' ); ?>
	<div class="wrap"><h1>Move website</h1>
	<p>This copies the database and all files of <b><?php echo esc_html( home_url() ); ?></b> to <b><?php echo esc_html( (string) wp_parse_url( NEXUS_MOVE_TO, PHP_URL_HOST ) ); ?></b>. Your visitors notice nothing, and nothing is changed here.</p>
	<p>The copy also contains the people and orders that are saved on this website. Keep this page open until it is done.</p>
	<p><button class="button button-primary" id="nexus-go">Start</button></p>
	<p><progress id="nexus-bar" max="100" value="0" style="width:320px;display:none"></progress></p><p id="nexus-say" role="status"></p></div>
	<script>
	(function () {
		var go = document.getElementById('nexus-go'), bar = document.getElementById('nexus-bar'), say = document.getElementById('nexus-say'), miss = 0;
		function step(again) {
			var b = new FormData(); b.append('action', 'nexus_move'); b.append('_n', <?php echo wp_json_encode( $nonce ); ?>); if (again) b.append('again', '1');
			fetch(ajaxurl, { method: 'POST', body: b, credentials: 'same-origin' }).then(function (r) { return r.json(); }).then(function (j) {
				if (!j.success) throw new Error(typeof j.data === 'string' ? j.data : 'This did not work.');
				miss = 0; bar.value = j.data.done; say.textContent = j.data.text; if (!j.data.end) step(false);
			}).catch(function (e) { if (++miss < 6) { say.textContent = 'Trying again'; setTimeout(function () { step(false); }, 3000 * miss); } else { say.textContent = e.message; go.disabled = false; miss = 0; } });
		}
		go.addEventListener('click', function () { go.disabled = true; bar.style.display = ''; say.textContent = 'Starting'; step(true); });
	})();
	</script>
	<?php
}

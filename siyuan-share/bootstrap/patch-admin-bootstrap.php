<?php
$path = $argv[1];
$source = file_get_contents($path);
$start = 'function seed_default_admin(PDO $pdo): void {';
$end = 'function csrf_token(): string {';
if (substr_count($source, $start) !== 1 || substr_count($source, $end) !== 1) {
    throw new RuntimeException('Unexpected Share administrator bootstrap');
}
[$before, $tail] = explode($start, $source, 2);
[$seed, $after] = explode($end, $tail, 2);
$defaultHash = "password_hash('123456', PASSWORD_DEFAULT)";
$prepare = '    $now = now();';
$insertEnd = ":updated_at)');";
if (substr_count($seed, $defaultHash) !== 1 || substr_count($seed, $prepare) !== 1
    || substr_count($seed, $insertEnd) !== 1) {
    throw new RuntimeException('Unexpected Share administrator initialization statements');
}
$provision = <<<'PHP'
    global $config;
    $bootstrapHash = $config['bootstrap_admin_password_hash'] ?? '';
    if (!is_string($bootstrapHash) || password_get_info($bootstrapHash)['algoName'] === 'unknown'
        || password_verify('123456', $bootstrapHash)) {
        throw new RuntimeException('Set bootstrap_admin_password_hash in the private Share config before initializing users');
    }
PHP;
$seed = str_replace(
    [$defaultHash, $prepare, $insertEnd],
    ['$bootstrapHash', $provision . "\n" . $prepare, ":updated_at) ON CONFLICT(username) DO NOTHING');"],
    $seed
);
if (file_put_contents($path, $before . $start . $seed . $end . $after) === false) {
    throw new RuntimeException('Could not apply Share bootstrap patch');
}

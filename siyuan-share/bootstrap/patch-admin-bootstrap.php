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
$validate = <<<'PHP'
function share_admin_password_hash_is_valid($hash): bool {
    return is_string($hash) && password_get_info($hash)['algoName'] !== 'unknown'
        && !password_verify('123456', $hash);
}

PHP;
$signature = 'function seed_default_admin(PDO $pdo, ?string $resetHash = null): void {';
$provision = <<<'PHP'
    global $config;
    $bootstrapHash = $resetHash ?? ($config['bootstrap_admin_password_hash'] ?? '');
    if (!share_admin_password_hash_is_valid($bootstrapHash)) {
        throw new RuntimeException('Set bootstrap_admin_password_hash in the private Share config before initializing users');
    }
PHP;
$seed = str_replace(
    [$defaultHash, $prepare, $insertEnd],
    ['$bootstrapHash', $provision . "\n" . $prepare, ":updated_at) ON CONFLICT(username) DO NOTHING');"],
    $seed
);
$source = $before . $validate . "\n" . $signature . $seed . $end . $after;
$reset = <<<'PHP'
function reset_database(string $adminHash): void {
    if (!share_admin_password_hash_is_valid($adminHash)) {
        throw new RuntimeException('A private administrator password is required before resetting Share data');
    }
PHP;
$route = <<<'PHP'
    require_admin();
    check_csrf();
    $phrase = trim((string)($_POST['confirm_phrase'] ?? ''));
PHP;
$resetCall = <<<'PHP'
    $password = (string)($_POST['admin_password'] ?? '');
    if (!password_verify($password, $admin['password_hash'])) {
        flash('error', '管理员密码错误');
        redirect('/admin');
    }
    if (!share_admin_password_hash_is_valid($admin['password_hash'])) {
        flash('error', '请先更改管理员密码，再重置数据');
        redirect('/admin');
    }
    reset_database(password_hash($password, PASSWORD_DEFAULT));
PHP;
$confirmationField = <<<'PHP'
    $content .= '<div><label for="reset-admin-password">当前管理员密码</label><input class="input" id="reset-admin-password" name="admin_password" type="password" autocomplete="current-password" required></div>';
    $content .= '<div><label>输入“确认删除”继续</label>
PHP;
$replacements = [
    'function reset_database(): void {' => $reset,
    "    seed_default_admin(\$pdo);\n    remove_dir" => "    seed_default_admin(\$pdo, \$adminHash);\n    remove_dir",
    $route => str_replace('require_admin();', '$admin = require_admin();', $route),
    '    $content .= \'<div><label>输入“确认删除”继续</label>' => $confirmationField,
    '    reset_database();' => $resetCall,
    '数据已重置，请使用默认管理员登录' => '数据已重置，请使用 admin 和执行重置前的管理员密码登录',
];
$source = str_replace("\r\n", "\n", $source);
foreach ($replacements as $original => $replacement) {
    if (substr_count($source, $original) !== 1) {
        throw new RuntimeException('Unexpected Share data reset statements');
    }
    $source = str_replace($original, $replacement, $source);
}
if (file_put_contents($path, $source) === false) {
    throw new RuntimeException('Could not apply Share bootstrap patch');
}

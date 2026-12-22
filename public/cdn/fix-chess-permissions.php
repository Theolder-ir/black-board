<?php
/**
 * اصلاح مجوزهای پوشهٔ chess
 *
 * این فایل را می‌توانید در public/cdn بگذارید تا با این آدرس اجرا شود:
 * https://black-board.ir/cdn/fix-chess-permissions.php?key=KEY
 *
 * اسکریپت خودش پوشهٔ chess را نزدیکِ خودش پیدا می‌کند (کنار فایل یا تا ۳ سطح بالاتر)
 * و فقط پوشه‌ای را انتخاب می‌کند که chess3d.js داخلش باشد.
 *
 * مجوز هدف:
 * - پوشه‌ها: 0755
 * - فایل‌ها: 0644
 *
 * بعد از اجرای موفق، این فایل را از هاست حذف کنید — چون داخل public/ است از وب دیده می‌شود.
 */
declare(strict_types=1);

// برای اجرای مرورگری، دسترسی را با یک کلید موقت محدود می‌کنیم؛ بعد از اجرا این فایل را حذف کنید.
const RUN_KEY = 'BB-chess-perm-2026-8f3c9d17a4e2';

@set_time_limit(120);

$isCli = PHP_SAPI === 'cli';
if (!$isCli) {
    $providedKey = isset($_GET['key']) && is_string($_GET['key']) ? $_GET['key'] : '';
    if (!hash_equals(RUN_KEY, $providedKey)) {
        http_response_code(403);
        header('Content-Type: text/plain; charset=utf-8');
        exit("Forbidden\n");
    }
    header('Content-Type: text/plain; charset=utf-8');
    header('Cache-Control: no-store, no-cache, must-revalidate, max-age=0');
}

function reportLine(string $line): void
{
    echo $line . PHP_EOL;
}

// پوشهٔ chess را نزدیکِ خود فایل پیدا می‌کنیم — مسیر ورودی از URL گرفته نمی‌شود تا
// هیچ‌کس نتواند به فایل‌های دیگرِ هاست دست بزند. نامزدها: کنارِ فایل، ۱، ۲ و ۳ سطح بالاتر.
function findChessDir(string $startDir): ?string
{
    $candidates = [
        $startDir . DIRECTORY_SEPARATOR . 'chess',
        dirname($startDir) . DIRECTORY_SEPARATOR . 'chess',
        dirname($startDir, 2) . DIRECTORY_SEPARATOR . 'chess',
        dirname($startDir, 3) . DIRECTORY_SEPARATOR . 'chess',
    ];

    $seen = [];
    foreach ($candidates as $candidate) {
        $real = realpath($candidate);
        if ($real === false || isset($seen[$real])) continue;
        $seen[$real] = true;
        // تأیید اضافی: فقط پوشه‌ای که واقعاً فایلِ ماژولِ شطرنج را دارد — نه هر پوشهٔ
        // تصادفی به نامِ chess.
        if (is_dir($real) && is_file($real . DIRECTORY_SEPARATOR . 'chess3d.js')) {
            return $real;
        }
    }
    return null;
}

$stats = [
    'directories' => 0,
    'files' => 0,
    'symlinks' => 0,
    'errors' => [],
];

function setPermission(string $path, int $mode, string $kind, array &$stats): void
{
    if (@chmod($path, $mode)) {
        $stats[$kind]++;
        return;
    }

    $stats['errors'][] = sprintf('%s: chmod %04o failed', $path, $mode);
}

reportLine('Chess permission fixer');
reportLine('Script dir: ' . __DIR__);

$root = findChessDir(__DIR__);
reportLine('Target: ' . ($root !== null ? $root : '(not found)'));
reportLine('');

if ($root === null) {
    http_response_code(404);
    reportLine('ERROR: a chess directory containing chess3d.js was not found near this file.');
    reportLine('Put this PHP file somewhere that chess/ is beside it or up to 3 levels above it');
    reportLine('(for example public/cdn/ works when chess/ sits next to server.js).');
    if ($isCli) exit(1);
    exit;
}

// خود پوشهٔ ریشه هم باید قابل ورود و خواندن باشد.
setPermission($root, 0755, 'directories', $stats);

try {
    $flags = FilesystemIterator::SKIP_DOTS | FilesystemIterator::CURRENT_AS_FILEINFO;
    $iterator = new RecursiveIteratorIterator(
        new RecursiveDirectoryIterator($root, $flags),
        RecursiveIteratorIterator::SELF_FIRST
    );

    foreach ($iterator as $entry) {
        $path = $entry->getPathname();

        // لینک نمادین را دنبال یا تغییر نمی‌دهیم تا بیرون از chess دستکاری نشود.
        if ($entry->isLink()) {
            $stats['symlinks']++;
            reportLine('SKIP symlink: ' . $path);
            continue;
        }

        if ($entry->isDir()) {
            setPermission($path, 0755, 'directories', $stats);
        } else {
            setPermission($path, 0644, 'files', $stats);
        }
    }
} catch (Throwable $e) {
    $stats['errors'][] = 'Iterator error: ' . $e->getMessage();
}

reportLine('Directories fixed: ' . $stats['directories']);
reportLine('Files fixed: ' . $stats['files']);
reportLine('Symlinks skipped: ' . $stats['symlinks']);

if ($stats['errors']) {
    reportLine('');
    reportLine('ERRORS:');
    foreach ($stats['errors'] as $error) reportLine(' - ' . $error);
    reportLine('');
    reportLine('Some permissions could not be changed. Check ownership of the files in cPanel/SSH.');
    if ($isCli) exit(1);
    http_response_code(500);
    exit;
}

reportLine('');
reportLine('DONE: directories are 0755 and files are 0644.');
reportLine('Delete fix-chess-permissions.php now — it is reachable from the web while it sits in public/.');

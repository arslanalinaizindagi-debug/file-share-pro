<?php
declare(strict_types=1);

@ini_set('memory_limit', '256M');
@ini_set('max_execution_time', '120');

header('Content-Type: application/json');
header('Cache-Control: no-store, no-cache, must-revalidate, max-age=0');

const MAX_ATTACHMENTS = 12;
const MAX_ATTACHMENT_BYTES = 31457280;
const MEMBER_TTL_SECONDS = 120;
const MEMBER_HEARTBEAT_SECONDS = 10;
const ROOM_NAME_MAX_LENGTH = 60;

$storageDir = __DIR__ . DIRECTORY_SEPARATOR . 'storage';
$attachmentsDir = $storageDir . DIRECTORY_SEPARATOR . 'attachments';
$stateFile = $storageDir . DIRECTORY_SEPARATOR . 'rooms.json';

ensureStorage($storageDir, $attachmentsDir, $stateFile);

$action = isset($_GET['action']) ? (string) $_GET['action'] : '';
$rawInput = file_get_contents('php://input');

if ($rawInput === false) {
    $rawInput = '';
}

if ($action === 'attachment_add' && $_SERVER['REQUEST_METHOD'] === 'POST' && $rawInput === '') {
    http_response_code(413);
    echo json_encode([
        'ok' => false,
        'error' => 'File too large for server (increase post_max_size in PHP)',
    ], JSON_UNESCAPED_SLASHES);
    exit;
}

$input = json_decode($rawInput ?: '{}', true);
if (!is_array($input)) {
    $input = [];
}

try {
    $response = withState($stateFile, function (array &$state) use ($action, $input): array {
        $membersPruned = cleanupExpiredMembers($state);

        switch ($action) {
            case 'ping':
                return [
                    'ok' => true,
                    'message' => 'pong',
                    '__stateChanged' => $membersPruned,
                ];

            case 'generate_match':
                $roomId = generateUniqueRoomCode($state['rooms']);
                ensureRoomExists($state, $roomId);
                return [
                    'ok' => true,
                    'room' => $roomId,
                    'roomName' => $state['rooms'][$roomId]['roomName'],
                ];

            case 'join':
            case 'poll':
                $roomId = normalizeRoom($input['room'] ?? '');
                $clientId = sanitizeClientId($input['clientId'] ?? '');
                if ($roomId === '' || $clientId === '') {
                    return failPayload('Room and clientId required');
                }

                ensureRoomExists($state, $roomId);
                $migrated = migrateRoomAttachments($roomId, $state['rooms'][$roomId]);
                $memberTouched = touchMember($state['rooms'][$roomId], $clientId);
                $payload = buildRoomPayload($roomId, $state['rooms'][$roomId]);
                $payload['__stateChanged'] = $membersPruned || $memberTouched || $migrated;
                return $payload;

            case 'update':
                $roomId = normalizeRoom($input['room'] ?? '');
                $clientId = sanitizeClientId($input['clientId'] ?? '');
                $shared = isset($input['shared']) && is_array($input['shared']) ? $input['shared'] : null;
                if ($roomId === '' || $clientId === '' || $shared === null) {
                    return failPayload('Invalid update payload');
                }

                ensureRoomExists($state, $roomId);
                touchMember($state['rooms'][$roomId], $clientId);
                migrateRoomAttachments($roomId, $state['rooms'][$roomId]);
                $state['rooms'][$roomId]['shared'] = sanitizeShared(
                    $roomId,
                    $state['rooms'][$roomId]['shared'],
                    $shared
                );
                $state['rooms'][$roomId]['lastUpdatedAt'] = timeMs();
                $state['rooms'][$roomId]['lastUpdatedBy'] = 'Participant';
                return buildRoomPayload($roomId, $state['rooms'][$roomId]);

            case 'attachment_add':
                $roomId = normalizeRoom($input['room'] ?? '');
                $clientId = sanitizeClientId($input['clientId'] ?? '');
                $attachment = isset($input['attachment']) && is_array($input['attachment']) ? $input['attachment'] : null;
                if ($roomId === '' || $clientId === '' || $attachment === null) {
                    return failPayload('Invalid attachment payload');
                }

                ensureRoomExists($state, $roomId);
                touchMember($state['rooms'][$roomId], $clientId);
                if (count($state['rooms'][$roomId]['shared']['attachments']) >= MAX_ATTACHMENTS) {
                    return failPayload('Max attachments reached');
                }

                $safeAttachment = persistAttachment($roomId, $attachment);
                if ($safeAttachment === null) {
                    return failPayload('Invalid attachment or file too large');
                }

                $safeAttachment['ownerId'] = $clientId;
                $state['rooms'][$roomId]['shared']['attachments'][] = $safeAttachment;
                $state['rooms'][$roomId]['lastUpdatedAt'] = timeMs();
                $state['rooms'][$roomId]['lastUpdatedBy'] = 'Participant';
                return buildRoomPayload($roomId, $state['rooms'][$roomId]);

            case 'attachment_remove':
                $roomId = normalizeRoom($input['room'] ?? '');
                $clientId = sanitizeClientId($input['clientId'] ?? '');
                $attachmentId = isset($input['attachmentId']) ? (string) $input['attachmentId'] : '';
                if ($roomId === '' || $clientId === '' || $attachmentId === '') {
                    return failPayload('Invalid attachment remove payload');
                }

                ensureRoomExists($state, $roomId);
                touchMember($state['rooms'][$roomId], $clientId);
                $attachments = &$state['rooms'][$roomId]['shared']['attachments'];
                $index = findAttachmentIndex($attachments, $attachmentId);
                if ($index < 0) {
                    return failPayload('Attachment not found');
                }
                if (($attachments[$index]['ownerId'] ?? '') !== $clientId) {
                    return failPayload('Only uploader can delete');
                }

                array_splice($attachments, $index, 1);
                deleteAttachmentFile($roomId, $attachmentId);
                $state['rooms'][$roomId]['lastUpdatedAt'] = timeMs();
                $state['rooms'][$roomId]['lastUpdatedBy'] = 'Participant';
                return buildRoomPayload($roomId, $state['rooms'][$roomId]);

            case 'attachment_get':
                $roomId = normalizeRoom($input['room'] ?? '');
                $clientId = sanitizeClientId($input['clientId'] ?? '');
                $attachmentId = sanitizeAttachmentId($input['attachmentId'] ?? '');
                if ($roomId === '' || $clientId === '' || $attachmentId === '') {
                    return failPayload('Invalid attachment get payload');
                }

                ensureRoomExists($state, $roomId);
                touchMember($state['rooms'][$roomId], $clientId);
                $attachments = $state['rooms'][$roomId]['shared']['attachments'] ?? [];
                $index = findAttachmentIndex($attachments, $attachmentId);
                if ($index < 0) {
                    return failPayload('Attachment not found');
                }

                $meta = attachmentMetaOnly($attachments[$index]);
                $dataUrl = loadAttachmentDataUrl($roomId, $attachments[$index]);
                if ($dataUrl === null) {
                    return failPayload('Attachment file missing on server');
                }

                return [
                    'ok' => true,
                    'attachment' => array_merge($meta, ['dataUrl' => $dataUrl]),
                    '__stateChanged' => false,
                ];

            case 'room_name_update':
                $roomId = normalizeRoom($input['room'] ?? '');
                $clientId = sanitizeClientId($input['clientId'] ?? '');
                if ($roomId === '' || $clientId === '') {
                    return failPayload('Invalid room name payload');
                }

                ensureRoomExists($state, $roomId);
                touchMember($state['rooms'][$roomId], $clientId);
                $state['rooms'][$roomId]['roomName'] = sanitizeRoomName($roomId, $input['roomName'] ?? '');
                $state['rooms'][$roomId]['lastUpdatedAt'] = timeMs();
                $state['rooms'][$roomId]['lastUpdatedBy'] = 'Participant';
                return buildRoomPayload($roomId, $state['rooms'][$roomId]);

            default:
                return failPayload('Unknown action');
        }
    });

    if (($response['ok'] ?? false) !== true) {
        http_response_code(400);
    }

    echo json_encode($response, JSON_UNESCAPED_SLASHES);
} catch (Throwable $error) {
    http_response_code(500);
    echo json_encode([
        'ok' => false,
        'error' => 'Server error',
    ], JSON_UNESCAPED_SLASHES);
}

function ensureStorage(string $storageDir, string $attachmentsDir, string $stateFile): void
{
    if (!is_dir($storageDir)) {
        mkdir($storageDir, 0775, true);
    }

    if (!is_dir($attachmentsDir)) {
        mkdir($attachmentsDir, 0775, true);
    }

    if (!file_exists($stateFile)) {
        file_put_contents($stateFile, json_encode(['rooms' => []], JSON_UNESCAPED_SLASHES));
    }
}

function withState(string $stateFile, callable $callback): array
{
    $handle = fopen($stateFile, 'c+');
    if ($handle === false) {
        throw new RuntimeException('Unable to open state file');
    }

    try {
        if (!flock($handle, LOCK_EX)) {
            throw new RuntimeException('Unable to lock state file');
        }

        rewind($handle);
        $raw = stream_get_contents($handle);
        $state = json_decode($raw ?: '{"rooms":[]}', true);
        if (!is_array($state) || !isset($state['rooms']) || !is_array($state['rooms'])) {
            $state = ['rooms' => []];
        }

        $response = $callback($state);
        $stateChanged = true;
        if (is_array($response) && array_key_exists('__stateChanged', $response)) {
            $stateChanged = (bool) $response['__stateChanged'];
            unset($response['__stateChanged']);
        }

        if ($stateChanged) {
            $encoded = json_encode($state, JSON_UNESCAPED_SLASHES);
            ftruncate($handle, 0);
            rewind($handle);
            fwrite($handle, $encoded === false ? '{"rooms":[]}' : $encoded);
            fflush($handle);
        }
        flock($handle, LOCK_UN);

        return $response;
    } finally {
        fclose($handle);
    }
}

function failPayload(string $message): array
{
    return [
        'ok' => false,
        'error' => $message,
    ];
}

function normalizeRoom($roomId): string
{
    if (!is_string($roomId)) {
        return '';
    }

    $safeRoom = strtolower(trim($roomId));
    $safeRoom = preg_replace('/[^a-z0-9-_]/', '', $safeRoom ?? '');
    return is_string($safeRoom) ? $safeRoom : '';
}

function sanitizeClientId($clientId): string
{
    if (!is_string($clientId)) {
        return '';
    }

    $value = trim($clientId);
    return $value !== '' ? substr($value, 0, 80) : '';
}

function sanitizeRoomName(string $roomId, $value): string
{
    $fallback = 'Room ' . $roomId;
    if (!is_string($value)) {
        return $fallback;
    }

    $normalized = preg_replace('/\s+/', ' ', trim($value));
    if (!is_string($normalized) || $normalized === '') {
        return $fallback;
    }

    return substr($normalized, 0, ROOM_NAME_MAX_LENGTH);
}

function defaultShared(): array
{
    return [
        'title' => '',
        'link' => '',
        'category' => 'general',
        'priority' => 'normal',
        'dueDate' => '',
        'tags' => '',
        'note' => '',
        'text' => '',
        'code' => '',
        'attachments' => [],
    ];
}

function ensureRoomExists(array &$state, string $roomId): void
{
    if (!isset($state['rooms'][$roomId]) || !is_array($state['rooms'][$roomId])) {
        $state['rooms'][$roomId] = [
            'roomName' => sanitizeRoomName($roomId, ''),
            'shared' => defaultShared(),
            'members' => [],
            'lastUpdatedAt' => null,
            'lastUpdatedBy' => 'Participant',
        ];
        return;
    }

    if (!isset($state['rooms'][$roomId]['members']) || !is_array($state['rooms'][$roomId]['members'])) {
        $state['rooms'][$roomId]['members'] = [];
    }
    if (!isset($state['rooms'][$roomId]['shared']) || !is_array($state['rooms'][$roomId]['shared'])) {
        $state['rooms'][$roomId]['shared'] = defaultShared();
    }
    if (!isset($state['rooms'][$roomId]['roomName'])) {
        $state['rooms'][$roomId]['roomName'] = sanitizeRoomName($roomId, '');
    }
}

function generateUniqueRoomCode(array $rooms): string
{
    for ($attempt = 0; $attempt < 200; $attempt++) {
        $code = (string) random_int(100000, 999999);
        if (!isset($rooms[$code])) {
            return $code;
        }
    }

    return substr((string) time(), -6);
}

function touchMember(array &$room, string $clientId): bool
{
    $now = time();
    $existing = isset($room['members'][$clientId]) && is_array($room['members'][$clientId])
        ? $room['members'][$clientId]
        : null;

    $lastSeenAt = $existing !== null && isset($existing['lastSeenAt']) ? (int) $existing['lastSeenAt'] : 0;
    if ($existing !== null && ($now - $lastSeenAt) < MEMBER_HEARTBEAT_SECONDS) {
        return false;
    }

    $room['members'][$clientId] = [
        'id' => $clientId,
        'label' => $existing !== null && isset($existing['label'])
            ? (string) $existing['label']
            : 'Member-' . substr($clientId, -4),
        'lastSeenAt' => $now,
    ];

    return true;
}

function cleanupExpiredMembers(array &$state): bool
{
    $changed = false;
    $now = time();
    foreach ($state['rooms'] as &$room) {
        if (!isset($room['members']) || !is_array($room['members'])) {
            $room['members'] = [];
            $changed = true;
            continue;
        }

        foreach ($room['members'] as $memberId => $member) {
            $lastSeenAt = isset($member['lastSeenAt']) ? (int) $member['lastSeenAt'] : 0;
            if ($lastSeenAt <= 0 || ($now - $lastSeenAt) > MEMBER_TTL_SECONDS) {
                unset($room['members'][$memberId]);
                $changed = true;
            }
        }
    }
    unset($room);

    return $changed;
}

function getRoomMembers(array $room): array
{
    if (!isset($room['members']) || !is_array($room['members'])) {
        return [];
    }

    $members = array_values($room['members']);
    usort($members, static function (array $left, array $right): int {
        return strcmp((string) ($left['id'] ?? ''), (string) ($right['id'] ?? ''));
    });

    return array_map(static function (array $member): array {
        return [
            'id' => (string) ($member['id'] ?? ''),
            'label' => (string) ($member['label'] ?? 'Member'),
        ];
    }, array_slice($members, 0, 100));
}

function buildRoomPayload(string $roomId, array $room): array
{
    $members = getRoomMembers($room);
    $shared = isset($room['shared']) && is_array($room['shared']) ? $room['shared'] : defaultShared();
    $shared = sanitizeSharedForClient($roomId, $shared);

    return [
        'ok' => true,
        'room' => $roomId,
        'roomName' => sanitizeRoomName($roomId, $room['roomName'] ?? ''),
        'shared' => $shared,
        'online' => count($members),
        'members' => $members,
        'lastUpdatedAt' => $room['lastUpdatedAt'] ?? null,
        'lastUpdatedBy' => $room['lastUpdatedBy'] ?? 'Participant',
    ];
}

function sanitizeSharedForClient(string $roomId, array $shared): array
{
    $attachments = [];
    if (isset($shared['attachments']) && is_array($shared['attachments'])) {
        foreach ($shared['attachments'] as $item) {
            if (!is_array($item)) {
                continue;
            }

            $meta = attachmentMetaOnly($item);
            $meta['ready'] = attachmentFileExists($roomId, $meta['id'])
                || (isset($item['dataUrl']) && is_string($item['dataUrl']) && $item['dataUrl'] !== '');
            $attachments[] = $meta;
        }
    }

    return [
        'title' => sanitizeString($shared['title'] ?? '', 120),
        'link' => sanitizeString($shared['link'] ?? '', 300),
        'category' => sanitizeString($shared['category'] ?? 'general', 40),
        'priority' => sanitizeString($shared['priority'] ?? 'normal', 20),
        'dueDate' => sanitizeString($shared['dueDate'] ?? '', 20),
        'tags' => sanitizeString($shared['tags'] ?? '', 200),
        'note' => sanitizeString($shared['note'] ?? '', 5000),
        'text' => sanitizeString($shared['text'] ?? '', 60000),
        'code' => sanitizeString($shared['code'] ?? '', 60000),
        'attachments' => $attachments,
    ];
}

function attachmentMetaOnly(array $item): array
{
    return [
        'id' => sanitizeAttachmentId($item['id'] ?? ''),
        'name' => sanitizeString(is_string($item['name'] ?? null) ? $item['name'] : 'file', 120),
        'mimeType' => sanitizeString(is_string($item['mimeType'] ?? null) ? $item['mimeType'] : 'application/octet-stream', 80),
        'size' => isset($item['size']) ? (int) $item['size'] : 0,
        'ownerId' => sanitizeString(is_string($item['ownerId'] ?? null) ? $item['ownerId'] : '', 80),
    ];
}

function sanitizeAttachmentId($value): string
{
    if (!is_string($value)) {
        return '';
    }

    $safe = preg_replace('/[^a-zA-Z0-9._-]/', '', trim($value));
    return is_string($safe) ? substr($safe, 0, 80) : '';
}

function getAttachmentsDir(string $roomId): string
{
    global $attachmentsDir;
    return $attachmentsDir . DIRECTORY_SEPARATOR . $roomId;
}

function getAttachmentFilePath(string $roomId, string $attachmentId): string
{
    return getAttachmentsDir($roomId) . DIRECTORY_SEPARATOR . sanitizeAttachmentId($attachmentId) . '.bin';
}

function attachmentFileExists(string $roomId, string $attachmentId): bool
{
    $id = sanitizeAttachmentId($attachmentId);
    if ($id === '') {
        return false;
    }

    return is_file(getAttachmentFilePath($roomId, $id));
}

function saveAttachmentFile(string $roomId, string $attachmentId, string $binary): bool
{
    $dir = getAttachmentsDir($roomId);
    if (!is_dir($dir) && !mkdir($dir, 0775, true) && !is_dir($dir)) {
        return false;
    }

    return file_put_contents(getAttachmentFilePath($roomId, $attachmentId), $binary) !== false;
}

function deleteAttachmentFile(string $roomId, string $attachmentId): void
{
    $path = getAttachmentFilePath($roomId, $attachmentId);
    if (is_file($path)) {
        unlink($path);
    }
}

function deleteAllRoomAttachmentFiles(string $roomId): void
{
    $dir = getAttachmentsDir($roomId);
    if (!is_dir($dir)) {
        return;
    }

    foreach (glob($dir . DIRECTORY_SEPARATOR . '*.bin') ?: [] as $filePath) {
        if (is_file($filePath)) {
            unlink($filePath);
        }
    }
}

function decodeDataUrl(string $dataUrl): ?array
{
    if (strpos($dataUrl, 'data:') !== 0) {
        return null;
    }

    $commaIndex = strpos($dataUrl, ',');
    if ($commaIndex === false) {
        return null;
    }

    $header = substr($dataUrl, 5, $commaIndex - 5);
    $base64Data = substr($dataUrl, $commaIndex + 1);
    if ($base64Data === false || $base64Data === '') {
        return null;
    }

    $binary = base64_decode($base64Data, true);
    if ($binary === false) {
        return null;
    }

    $mimeType = 'application/octet-stream';
    if (is_string($header) && strpos($header, ';') !== false) {
        $mimeType = explode(';', $header, 2)[0];
    } elseif (is_string($header) && $header !== '') {
        $mimeType = $header;
    }

    return [
        'binary' => $binary,
        'mimeType' => $mimeType,
        'size' => strlen($binary),
    ];
}

function loadAttachmentDataUrl(string $roomId, array $item): ?string
{
    $meta = attachmentMetaOnly($item);
    if ($meta['id'] === '') {
        return null;
    }

    $path = getAttachmentFilePath($roomId, $meta['id']);
    if (is_file($path)) {
        $binary = file_get_contents($path);
        if ($binary === false) {
            return null;
        }

        return 'data:' . $meta['mimeType'] . ';base64,' . base64_encode($binary);
    }

    if (isset($item['dataUrl']) && is_string($item['dataUrl']) && strpos($item['dataUrl'], 'data:') === 0) {
        return $item['dataUrl'];
    }

    return null;
}

function persistAttachment(string $roomId, array $item): ?array
{
    $dataUrl = isset($item['dataUrl']) && is_string($item['dataUrl']) ? $item['dataUrl'] : '';
    if ($dataUrl === '') {
        return null;
    }

    $decoded = decodeDataUrl($dataUrl);
    if ($decoded === null) {
        return null;
    }

    if ($decoded['size'] > MAX_ATTACHMENT_BYTES) {
        return null;
    }

    $id = sanitizeAttachmentId(is_string($item['id'] ?? null) ? $item['id'] : '');
    if ($id === '') {
        $id = sanitizeAttachmentId(uniqid('att_', true));
    }

    if (!saveAttachmentFile($roomId, $id, $decoded['binary'])) {
        return null;
    }

    return [
        'id' => $id,
        'name' => sanitizeString(is_string($item['name'] ?? null) ? $item['name'] : 'file', 120),
        'mimeType' => sanitizeString(
            is_string($item['mimeType'] ?? null) && $item['mimeType'] !== ''
                ? $item['mimeType']
                : $decoded['mimeType'],
            80
        ),
        'size' => $decoded['size'],
        'ownerId' => sanitizeString(is_string($item['ownerId'] ?? null) ? $item['ownerId'] : '', 80),
    ];
}

function migrateLegacyAttachmentToDisk(string $roomId, array &$item): void
{
    if (attachmentFileExists($roomId, (string) ($item['id'] ?? ''))) {
        unset($item['dataUrl']);
        return;
    }

    if (!isset($item['dataUrl']) || !is_string($item['dataUrl']) || strpos($item['dataUrl'], 'data:') !== 0) {
        return;
    }

    $decoded = decodeDataUrl($item['dataUrl']);
    if ($decoded === null) {
        return;
    }

    $id = sanitizeAttachmentId($item['id'] ?? '');
    if ($id === '') {
        return;
    }

    if (saveAttachmentFile($roomId, $id, $decoded['binary'])) {
        unset($item['dataUrl']);
        if (!isset($item['size']) || (int) $item['size'] <= 0) {
            $item['size'] = $decoded['size'];
        }
    }
}

function migrateRoomAttachments(string $roomId, array &$room): bool
{
    if (!isset($room['shared']['attachments']) || !is_array($room['shared']['attachments'])) {
        return false;
    }

    $changed = false;
    foreach ($room['shared']['attachments'] as &$item) {
        if (!is_array($item)) {
            continue;
        }

        $hadEmbedded = isset($item['dataUrl']) && is_string($item['dataUrl']) && $item['dataUrl'] !== '';
        migrateLegacyAttachmentToDisk($roomId, $item);
        if ($hadEmbedded && !isset($item['dataUrl'])) {
            $changed = true;
        }
    }
    unset($item);

    return $changed;
}

function sanitizeShared(string $roomId, array $current, array $incoming): array
{
    return [
        'title' => sanitizeString($incoming['title'] ?? $current['title'] ?? '', 120),
        'link' => sanitizeString($incoming['link'] ?? $current['link'] ?? '', 300),
        'category' => sanitizeString($incoming['category'] ?? $current['category'] ?? 'general', 40),
        'priority' => sanitizeString($incoming['priority'] ?? $current['priority'] ?? 'normal', 20),
        'dueDate' => sanitizeString($incoming['dueDate'] ?? $current['dueDate'] ?? '', 20),
        'tags' => sanitizeString($incoming['tags'] ?? $current['tags'] ?? '', 200),
        'note' => sanitizeString($incoming['note'] ?? $current['note'] ?? '', 5000),
        'text' => sanitizeString($incoming['text'] ?? $current['text'] ?? '', 60000),
        'code' => sanitizeString($incoming['code'] ?? $current['code'] ?? '', 60000),
        'attachments' => resolveAttachmentsUpdate(
            $roomId,
            isset($current['attachments']) && is_array($current['attachments']) ? $current['attachments'] : [],
            $incoming
        ),
    ];
}

function resolveAttachmentsUpdate(string $roomId, array $current, array $incoming): array
{
    if (!array_key_exists('attachments', $incoming)) {
        return $current;
    }

    $sanitized = sanitizeAttachmentsForRoom($roomId, $incoming['attachments']);
    if (count($sanitized) === 0) {
        deleteAllRoomAttachmentFiles($roomId);
        return [];
    }

    return mergeAttachments($current, $sanitized);
}

function mergeAttachments(array $current, array $incoming): array
{
    $byId = [];

    foreach ($current as $item) {
        if (!is_array($item)) {
            continue;
        }

        $id = sanitizeAttachmentId($item['id'] ?? '');
        if ($id !== '') {
            $byId[$id] = $item;
        }
    }

    foreach ($incoming as $item) {
        if (!is_array($item)) {
            continue;
        }

        $id = sanitizeAttachmentId($item['id'] ?? '');
        if ($id !== '') {
            $byId[$id] = $item;
        }
    }

    return array_slice(array_values($byId), 0, MAX_ATTACHMENTS);
}

function sanitizeString($value, int $maxLength): string
{
    if (!is_string($value)) {
        return '';
    }

    return substr($value, 0, $maxLength);
}

function sanitizeAttachmentsForRoom(string $roomId, $value): array
{
    if (!is_array($value)) {
        return [];
    }

    $result = [];
    foreach ($value as $item) {
        if (count($result) >= MAX_ATTACHMENTS) {
            break;
        }

        if (!is_array($item)) {
            continue;
        }

        $hasDataUrl = isset($item['dataUrl']) && is_string($item['dataUrl']) && strpos($item['dataUrl'], 'data:') === 0;
        if ($hasDataUrl) {
            $safe = persistAttachment($roomId, $item);
            if ($safe !== null) {
                $result[] = $safe;
            }
            continue;
        }

        $meta = attachmentMetaOnly($item);
        if ($meta['id'] !== '' && attachmentFileExists($roomId, $meta['id'])) {
            $result[] = $meta;
        }
    }

    return $result;
}

function findAttachmentIndex(array $attachments, string $attachmentId): int
{
    foreach ($attachments as $index => $attachment) {
        if (($attachment['id'] ?? '') === $attachmentId) {
            return (int) $index;
        }
    }

    return -1;
}

function timeMs(): int
{
    return (int) round(microtime(true) * 1000);
}

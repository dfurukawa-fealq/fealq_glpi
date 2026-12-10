<?php

require_once __DIR__ . '/kanban_tasks.php';
require_once __DIR__ . '/ticket_attendance.php';

const DASHGLPI_KANBAN_ORDER_TABLE = 'glpi_plugin_dashglpi_kanban_order';

function dashglpi_kanban_order_ensure_schema(): void
{
    static $ready = false;
    if ($ready) {
        return;
    }
    dashglpi_db()->exec(
        'CREATE TABLE IF NOT EXISTS ' . DASHGLPI_KANBAN_ORDER_TABLE . " (
            item_type VARCHAR(8) NOT NULL,
            item_id INT UNSIGNED NOT NULL,
            status TINYINT UNSIGNED NOT NULL,
            position INT UNSIGNED NOT NULL,
            PRIMARY KEY (item_type, item_id),
            KEY kanban_column_order (status, position)
        ) ENGINE=InnoDB"
    );
    $ready = true;
}

function dashglpi_kanban_with_positions(array $rows, string $type): array
{
    if (!$rows) {
        return $rows;
    }
    dashglpi_kanban_order_ensure_schema();
    $positions = [];
    foreach (array_chunk(array_column($rows, 'id'), 500) as $ids) {
        $placeholders = implode(',', array_fill(0, count($ids), '?'));
        foreach (dashglpi_fetch_all(
            'SELECT item_id, status, position FROM ' . DASHGLPI_KANBAN_ORDER_TABLE
            . " WHERE item_type = ? AND item_id IN ($placeholders)",
            array_merge([$type], $ids)
        ) as $position) {
            $positions[(int) $position['item_id']] = $position;
        }
    }
    foreach ($rows as &$row) {
        $saved = $positions[(int) $row['id']] ?? null;
        $row['kanban_position'] = $saved && (int) $saved['status'] === (int) $row['status']
            ? (int) $saved['position'] : null;
    }
    unset($row);
    return $rows;
}

function dashglpi_kanban_assert_item_access(string $type, int $id, bool $moving): void
{
    $context = dashglpi_current_user_context();
    if ($type === 'task') {
        dashglpi_kanban_task_assert_access($id);
        if (empty($context['lock_my_tasks'])) {
            return;
        }
        $scope = dashglpi_kanban_task_scope(true, 'kt');
        if (dashglpi_fetch_one(
            'SELECT kt.id FROM ' . DASHGLPI_KANBAN_TASKS_TABLE . ' kt WHERE kt.id = ? AND kt.is_deleted = 0' . $scope['sql'],
            array_merge([$id], $scope['params'])
        )) {
            return;
        }
    } elseif ((!$moving || empty($context['has_profile_rule'])) && dashglpi_ticket_is_accessible($id)
        && dashglpi_ticket_exists($id)) {
        $access = dashglpi_attendance_request('ticket_attendance_config.php', $id, ['action' => 'kanban_access']);
        if (!empty($access['ok']) && (!$moving || !empty($access['can_reorder']))) {
            return;
        }
    }
    throw new RuntimeException('Item indisponível para movimentação no Kanban.', 403);
}

function dashglpi_kanban_lock_item(PDO $pdo, string $type, int $id, int $status): void
{
    $table = $type === 'task' ? DASHGLPI_KANBAN_TASKS_TABLE : dashglpi_itil_type('ticket')['table'];
    $stmt = $pdo->prepare("SELECT status FROM $table WHERE id = ? AND is_deleted = 0 FOR UPDATE");
    $stmt->execute([$id]);
    if ((int) $stmt->fetchColumn() !== $status) {
        throw new RuntimeException('O item mudou de coluna ou saiu do quadro. A lista será atualizada.', 409);
    }
}

function dashglpi_kanban_lock_columns(PDO $pdo, int $from, int $status): void
{
    // As linhas de coluna serializam movimentos, inclusive para destinos vazios.
    $stmt = $pdo->prepare(
        'INSERT INTO ' . DASHGLPI_KANBAN_ORDER_TABLE . " (item_type, item_id, status, position)
         VALUES ('column', ?, ?, 0) ON DUPLICATE KEY UPDATE position = 0"
    );
    foreach (array_unique([min($from, $status), max($from, $status)]) as $column) {
        $stmt->execute([$column, $column]);
    }
}

/** Ordena a coluna inteira, inclusive as linhas que o usuário não pode ver. */
function dashglpi_kanban_order_column(PDO $pdo, int $status): array
{
    $ticketTable = dashglpi_itil_type('ticket')['table'];
    $stmt = $pdo->prepare(
        "SELECT items.item_type, items.item_id, saved.position
         FROM (
             SELECT 'ticket' AS item_type, id AS item_id, date AS ticket_date, 0 AS task_seq
             FROM $ticketTable WHERE status = ? AND is_deleted = 0 AND date >= '1970-01-01 00:00:00'
             UNION ALL
             SELECT 'task', id, NULL, nseq FROM " . DASHGLPI_KANBAN_TASKS_TABLE . " WHERE status = ? AND is_deleted = 0
         ) items
         LEFT JOIN " . DASHGLPI_KANBAN_ORDER_TABLE . " saved
             ON saved.item_type = items.item_type AND saved.item_id = items.item_id AND saved.status = ?
         ORDER BY saved.position IS NULL, saved.position, items.item_type DESC,
                  items.ticket_date DESC, items.task_seq, items.item_id"
    );
    $stmt->execute([$status, $status, $status]);
    $items = [];
    foreach ($stmt->fetchAll() as $item) {
        $items[$item['item_type'] . ':' . $item['item_id']] = $item;
    }
    return $items;
}

function dashglpi_kanban_save_placement(PDO $pdo, int $status, string $key, string $side, ?string $anchorKey = null): void
{
    $items = dashglpi_kanban_order_column($pdo, $status);
    if (!isset($items[$key]) || ($anchorKey !== null && !isset($items[$anchorKey]))) {
        throw new RuntimeException('O item saiu da coluna. A lista será atualizada.', 409);
    }
    $moved = $items[$key];
    unset($items[$key]);
    $keys = array_keys($items);
    $index = match ($side) {
        'top' => 0,
        'end' => count($items),
        default => array_search($anchorKey, $keys, true) + (int) ($side === 'after'),
    };
    $items = array_values($items);
    array_splice($items, $index, 0, [$moved]);

    // Persiste até a última posição explícita, mantendo a ordem padrão após ela.
    $last = $index;
    foreach ($items as $i => $item) {
        if ($item['position'] !== null) {
            $last = max($i, $last);
        }
    }
    $changes = [];
    for ($i = 0; $i <= $last; $i++) {
        $item = $items[$i];
        if ((int) $item['position'] !== $i + 1) {
            $changes[] = [$item['item_type'], (int) $item['item_id'], $status, $i + 1];
        }
    }
    foreach (array_chunk($changes, 250) as $chunk) {
        $values = implode(',', array_fill(0, count($chunk), '(?, ?, ?, ?)'));
        $save = $pdo->prepare(
            'INSERT INTO ' . DASHGLPI_KANBAN_ORDER_TABLE . " (item_type, item_id, status, position) VALUES $values
             ON DUPLICATE KEY UPDATE status = VALUES(status), position = VALUES(position)"
        );
        $save->execute(array_merge(...$chunk));
    }
}

function dashglpi_kanban_place_item(array $input): array
{
    $type = $input['item_type'] ?? '';
    $id = filter_var($input['item_id'] ?? null, FILTER_VALIDATE_INT);
    $from = filter_var($input['from_status'] ?? null, FILTER_VALIDATE_INT);
    $status = filter_var($input['status'] ?? null, FILTER_VALIDATE_INT);
    $side = $input['side'] ?? '';
    if (!in_array($type, ['ticket', 'task'], true) || $id <= 0
        || $from < 1 || $from > 6 || $status < 1 || $status > 6
        || !in_array($side, ['before', 'after', 'end'], true)) {
        throw new RuntimeException('Movimento inválido no Kanban.', 400);
    }

    $forceTop = $type === 'task' && $from !== $status;
    $anchorType = $input['anchor_type'] ?? '';
    $anchorId = filter_var($input['anchor_id'] ?? null, FILTER_VALIDATE_INT);
    $key = "$type:$id";
    $anchorKey = null;
    if (!$forceTop && $side !== 'end') {
        if (!in_array($anchorType, ['ticket', 'task'], true) || $anchorId <= 0 || ($type === $anchorType && $id === $anchorId)) {
            throw new RuntimeException('Referência inválida no Kanban.', 400);
        }
        $anchorKey = "$anchorType:$anchorId";
    }

    dashglpi_kanban_tasks_ensure_schema();
    dashglpi_kanban_order_ensure_schema();
    dashglpi_kanban_assert_item_access($type, $id, true);
    if ($anchorKey !== null) {
        dashglpi_kanban_assert_item_access($anchorType, $anchorId, false);
    }

    $pdo = dashglpi_db();
    $pdo->beginTransaction();
    try {
        dashglpi_kanban_lock_columns($pdo, $from, $status);
        dashglpi_kanban_lock_item($pdo, $type, $id, $type === 'ticket' ? $status : $from);
        if ($anchorKey !== null) {
            dashglpi_kanban_lock_item($pdo, $anchorType, $anchorId, $status);
        }

        if ($forceTop) {
            $move = $pdo->prepare(
                'UPDATE ' . DASHGLPI_KANBAN_TASKS_TABLE . '
                 SET status = ?, nseq = ?, revision = revision + 1, date_mod = NOW() WHERE id = ?'
            );
            $move->execute([$status, dashglpi_kanban_task_next_nseq($status, 0), $id]);
        }

        dashglpi_kanban_save_placement($pdo, $status, $key, $forceTop ? 'top' : $side, $anchorKey);
        $pdo->commit();
        return ['status' => $status];
    } catch (Throwable $error) {
        $pdo->rollBack();
        throw $error;
    }
}

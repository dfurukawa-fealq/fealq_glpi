<?php

// Run against an empty, disposable MySQL database named dashglpi_kanban_test.
if (PHP_SAPI !== 'cli' || getenv('DASHGLPI_KANBAN_TEST') !== '1') {
    exit(1);
}

function connectKanbanTestDb(): PDO
{
    return new PDO(
        'mysql:host=' . getenv('KANBAN_TEST_DB_HOST') . ';dbname=dashglpi_kanban_test;charset=utf8mb4',
        'kanban_test',
        (string) getenv('KANBAN_TEST_DB_PASSWORD'),
        [PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION, PDO::ATTR_DEFAULT_FETCH_MODE => PDO::FETCH_ASSOC, PDO::ATTR_EMULATE_PREPARES => false]
    );
}

function dashglpi_db(): PDO
{
    static $pdo;
    if ($pdo instanceof PDO) {
        return $pdo;
    }
    for ($attempt = 0; ; $attempt++) {
        try {
            return $pdo = connectKanbanTestDb();
        } catch (PDOException $error) {
            if ($attempt >= 20) {
                throw $error;
            }
            sleep(1);
        }
    }
}

function dashglpi_fetch_all(string $sql, array $params = []): array
{
    $stmt = dashglpi_db()->prepare($sql);
    $stmt->execute($params);
    return $stmt->fetchAll();
}

function dashglpi_fetch_one(string $sql, array $params = []): ?array
{
    return dashglpi_fetch_all($sql, $params)[0] ?? null;
}

function dashglpi_current_user_context(): array
{
    return ['user_id' => 1, 'has_profile_rule' => true, 'lock_my_tasks' => false];
}

function dashglpi_scoped_entity_sql(string $field): array
{
    return ['sql' => " AND $field = ?", 'params' => [1]];
}

require_once __DIR__ . '/../inc/kanban_order.php';

function checkKanbanOrder(int $status, array $expected): void
{
    $actual = array_keys(dashglpi_kanban_order_column(dashglpi_db(), $status));
    if ($actual !== $expected) {
        throw new RuntimeException('Unexpected column order: ' . json_encode($actual));
    }
}

$pdo = dashglpi_db();
if ($pdo->query('SHOW TABLES')->fetchColumn()) {
    throw new RuntimeException('The test requires an empty database.');
}
$pdo->exec('CREATE TABLE glpi_tickets (id INT PRIMARY KEY, status TINYINT, date DATETIME, is_deleted TINYINT) ENGINE=InnoDB');
$pdo->exec('CREATE TABLE glpi_entities (id INT PRIMARY KEY, name VARCHAR(50), completename VARCHAR(50))');
$pdo->exec('CREATE TABLE glpi_users (id INT PRIMARY KEY, name VARCHAR(50), firstname VARCHAR(50), realname VARCHAR(50), is_active TINYINT, is_deleted TINYINT)');
$pdo->exec("INSERT INTO glpi_tickets VALUES
    (11, 4, '2026-11-30 12:00:00', 0), (12, 4, '2026-11-29 12:00:00', 0), (13, 4, '2026-11-28 12:00:00', 0),
    (14, 4, '2026-11-27 12:00:00', 1)");
dashglpi_kanban_tasks_ensure_schema();
dashglpi_kanban_order_ensure_schema();
$pdo->exec('INSERT INTO ' . DASHGLPI_KANBAN_TASKS_TABLE . " (id, name, status, nseq, entities_id, owner_users_id) VALUES
    (11, 'A', 1, 1, 1, 1), (21, 'B', 1, 2, 1, 1), (22, 'C', 4, 1, 2, 2)");

checkKanbanOrder(4, ['ticket:11', 'ticket:12', 'ticket:13', 'task:22']);
$pdo->beginTransaction();
dashglpi_kanban_lock_columns($pdo, 4, 4);
dashglpi_kanban_save_placement($pdo, 4, 'ticket:13', 'before', 'ticket:11');
$pdo->commit();
checkKanbanOrder(4, ['ticket:13', 'ticket:11', 'ticket:12', 'task:22']);

foreach ([11, 21] as $id) {
    dashglpi_kanban_place_item([
        'item_type' => 'task', 'item_id' => $id, 'from_status' => 1, 'status' => 4,
        'side' => 'after', 'anchor_type' => 'ticket', 'anchor_id' => 13,
    ]);
}
checkKanbanOrder(4, ['task:21', 'task:11', 'ticket:13', 'ticket:11', 'ticket:12', 'task:22']);
checkKanbanOrder(1, []);

dashglpi_kanban_place_item([
    'item_type' => 'task', 'item_id' => 11, 'from_status' => 4, 'status' => 4,
    'side' => 'before', 'anchor_type' => 'task', 'anchor_id' => 21,
]);
checkKanbanOrder(4, ['task:11', 'task:21', 'ticket:13', 'ticket:11', 'ticket:12', 'task:22']);

try {
    dashglpi_kanban_place_item([
        'item_type' => 'task', 'item_id' => 21, 'from_status' => 1, 'status' => 4, 'side' => 'end',
    ]);
    throw new RuntimeException('The stale move should have been rejected.');
} catch (RuntimeException $error) {
    if ($error->getCode() !== 409) {
        throw $error;
    }
}
checkKanbanOrder(4, ['task:11', 'task:21', 'ticket:13', 'ticket:11', 'ticket:12', 'task:22']);

$rows = dashglpi_kanban_with_positions([['id' => 13, 'status' => 4], ['id' => 12, 'status' => 4]], 'ticket');
if (array_column($rows, 'kanban_position') !== [3, null]) {
    throw new RuntimeException('Saved and default positions were not returned correctly.');
}
if (array_column(dashglpi_kanban_tasks_list(['my_tasks' => '0']), 'id') !== [11, 21]) {
    throw new RuntimeException('The task list did not return the saved order for the current entity scope.');
}

$other = connectKanbanTestDb();
$other->exec('SET SESSION innodb_lock_wait_timeout = 1');
$pdo->beginTransaction();
$other->beginTransaction();
try {
    dashglpi_kanban_lock_columns($pdo, 1, 4);
    dashglpi_kanban_lock_columns($other, 2, 4);
    throw new RuntimeException('The second connection should have waited for the destination column.');
} catch (PDOException $error) {
    if ((int) ($error->errorInfo[1] ?? 0) !== 1205) {
        throw $error;
    }
} finally {
    $other->rollBack();
    $pdo->rollBack();
}
echo "PASS: mixed order, forced top, same-column reorder, stale status, visible positions, and concurrent column locks.\n";

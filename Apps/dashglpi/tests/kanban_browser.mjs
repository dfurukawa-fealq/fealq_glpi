import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';

function installFixtures() {
    const tickets = [
        { id: 11, name: 'Acima', status: 4, date: '2026-11-30', itemtype: 'ticket' },
        { id: 12, name: 'Abaixo', status: 4, date: '2026-11-28', itemtype: 'ticket' },
        { id: 13, name: 'Na origem', status: 1, date: '2026-11-26', itemtype: 'ticket' },
        { id: 14, name: 'Para mover pelo menu', status: 1, date: '2026-11-25', itemtype: 'ticket' },
    ];
    const tasks = [{ id: 11, name: 'Card', status: 1, nseq: 1, itemtype: 'dashglpi_task' }];
    const posts = [];
    const updates = [];
    let pending;
    let failPosition = false;
    let denyStatus = false;
    window.requestAnimationFrame = callback => setTimeout(callback, 16);
    window.cancelAnimationFrame = clearTimeout;
    Object.assign(window, {
        PLUGIN_ROOT: '',
        DASHGLPI_IS_RESTRICTED_VIEW: false,
        DASHGLPI_IS_HELPDESK_VIEW: false,
        DashState: {},
        filteredTicketsForCurrentFilters: () => tickets,
        filteredKanbanTasksForCurrentFilters: () => tasks,
        formatDateTime: date => date,
        escHtml: value => String(value ?? '').replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('"', '&quot;'),
        openTicketDetailModal: (_, options) => { pending = options; },
        loadTicketLists: async () => renderKanbanBoard(),
        dashglpiAttendanceQuickUpdate: async (id, payload, expectedStatus) => {
            updates.push({ id, payload, expectedStatus });
            if (denyStatus) {
                denyStatus = false;
                return { ok: false, error: 'Transição não permitida.' };
            }
            const ticket = tickets.find(row => row.id === id);
            ticket.status = payload.status;
            return { ok: true };
        },
        dashglpiPostForm: async (_, fields) => {
            posts.push(fields);
            if (failPosition) {
                failPosition = false;
                return { ok: false, error: 'Falha simulada.' };
            }
            const item = (fields.item_type === 'task' ? tasks : tickets).find(row => row.id === Number(fields.item_id));
            const ordered = sortKanbanColumnCards([...tickets, ...tasks].filter(row => row !== item && row.status === fields.status));
            const anchor = ordered.findIndex(row => row.id === Number(fields.anchor_id)
                && (isDashglpiKanbanTask(row) ? 'task' : 'ticket') === fields.anchor_type);
            const top = fields.item_type === 'task' && fields.from_status !== fields.status;
            ordered.splice(top ? 0 : anchor < 0 ? ordered.length : anchor + Number(fields.side === 'after'), 0, item);
            item.status = fields.status;
            ordered.forEach((row, index) => { row.kanban_position = index + 1; });
            return { ok: true };
        },
        kanbanFixture: {
            posts, updates, tasks, pending: () => pending,
            fail: () => { failPosition = true; }, deny: () => { denyStatus = true; },
        },
    });
}

async function exerciseBoard() {
    const { posts, updates, tasks, pending, fail, deny } = window.kanbanFixture;
    const result = document.getElementById('result');
    const card = key => document.querySelector('[data-kanban-key="' + key + '"]');
    const lane = status => document.querySelector('.kanban-swimlane[data-status="' + status + '"]');
    const check = (condition, message) => { if (!condition) throw new Error(message); };
    const idle = async () => {
        for (let i = 0; kanbanMoveBusy && i < 40; i++) await new Promise(resolve => setTimeout(resolve, 5));
        check(!kanbanMoveBusy, 'Movimento não terminou');
    };
    const start = key => {
        const transfer = new DataTransfer();
        card(key).dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: transfer }));
        check(card(key).classList.contains('is-dragging'), 'Arraste não iniciou');
        return transfer;
    };
    const at = (kind, element, transfer, offset = 2) => {
        const box = element.getBoundingClientRect();
        element.dispatchEvent(new DragEvent(kind, {
            bubbles: true, cancelable: true, dataTransfer: transfer,
            clientX: box.left + 8, clientY: box.top + offset,
        }));
    };
    const frame = () => new Promise(resolve => requestAnimationFrame(resolve));

    try {
        renderKanbanBoard();
        const vertical = start('ticket:12');
        at('dragover', card('ticket:11'), vertical);
        await frame();
        check(card('ticket:11').classList.contains('kanban-drop-before'), 'Prévia vertical incorreta');
        at('drop', card('ticket:11'), vertical);
        await idle();
        check(posts.length === 1 && posts[0].side === 'before' && posts[0].anchor_id === '11'
            && kanbanLaneCards(lane(4))[0] === card('ticket:12') && !pending(), 'Ticket não mudou de posição');
        const horizontal = start('task:11');
        at('dragover', card('ticket:11'), horizontal, 32);
        await frame();
        check(lane(4).classList.contains('kanban-drop-at-top'), 'Card não indicou o topo do destino');
        at('drop', card('ticket:11'), horizontal, 32);
        await idle();
        check(posts.length === 2 && !posts[1].anchor_id && kanbanLaneCards(lane(4))[0] === card('task:11')
            && tasks[0].status === 4, 'Card não foi enviado para o topo');

        const board = document.getElementById('ticketsKanban');
        board.style.width = '630px';
        board.scrollLeft = 0;
        const horizontalScroll = start('ticket:13');
        const bounds = board.getBoundingClientRect();
        board.querySelector('.kanban-board').dispatchEvent(new DragEvent('dragover', {
            bubbles: true, cancelable: true, dataTransfer: horizontalScroll,
            clientX: bounds.left + board.clientWidth - 10, clientY: bounds.top + 90,
        }));
        await frame();
        check(board.scrollLeft > 0, 'Rolagem horizontal não iniciou');
        card('ticket:13').dispatchEvent(new DragEvent('dragend', { bubbles: true }));
        board.style.width = '';
        board.scrollLeft = 0;

        const pendingLane = lane(4);
        pendingLane.style.minHeight = '0';
        pendingLane.style.flex = '0 0 135px';
        const verticalScroll = start('ticket:12');
        at('dragover', pendingLane, verticalScroll, pendingLane.clientHeight - 8);
        await frame();
        check(pendingLane.scrollTop > 0, 'Rolagem vertical não iniciou');
        card('ticket:12').dispatchEvent(new DragEvent('dragend', { bubbles: true }));
        pendingLane.removeAttribute('style');
        pendingLane.scrollTop = 0;
        await frame();

        const waiting = start('ticket:13');
        at('drop', card('ticket:11'), waiting);
        await idle();
        check(updates.length === 1 && updates[0].expectedStatus === 1 && updates[0].payload.status === 4
            && !('reason' in updates[0].payload) && !pending(), 'Pendência abriu janela ou solicitou motivo');
        check(posts[2].anchor_id === '11' && posts[2].side === 'before'
            && card('ticket:13').nextElementSibling === card('ticket:11'), 'Pendência perdeu a posição escolhida');

        const moveFromMenu = status => {
            card('ticket:14').querySelector('[data-kanban-move]').click();
            check(document.querySelector('dialog').open, 'Menu não abriu');
            document.querySelector('[data-kanban-menu-status="' + status + '"]').click();
        };
        deny();
        moveFromMenu(4);
        await idle();
        check(updates.length === 2 && posts.length === 3 && lane(1).contains(card('ticket:14')), 'Mudança recusada alterou o quadro');

        fail();
        moveFromMenu(4);
        await idle();
        const retry = document.querySelector('[data-kanban-retry-position]');
        check(!retry.hidden && posts.length === 4 && lane(4).contains(card('ticket:14')), 'Falha de posição não foi recuperável');
        retry.click();
        await idle();
        check(updates.length === 3 && posts.length === 5 && posts[4].side === 'end'
            && kanbanLaneCards(lane(4)).at(-1) === card('ticket:14'), 'A repetição não reaplicou apenas a posição do menu');

        moveFromMenu(5);
        check(pending()?.inline && pending()?.attendanceStatus === 5 && posts.length === 5, 'Solucionado perdeu a confirmação');
        result.textContent = 'PASS';
    } catch (error) {
        result.textContent = 'FAIL: ' + error.message;
    }
}

const temp = await mkdtemp(join(tmpdir(), 'dashglpi-kanban-'));
try {
    const chrome = process.env.CHROME_BIN || (process.platform === 'win32'
        ? 'C:/Program Files/Google/Chrome/Application/chrome.exe' : 'chromium');
    const css = await readFile(new URL('../public/css/style.css', import.meta.url), 'utf8');
    const script = await readFile(new URL('../public/js/script.kanban.js', import.meta.url), 'utf8');
    const page = join(temp, 'board.html');
    await writeFile(page, `<!doctype html><meta charset="utf-8"><style>${css}</style><body class="light-mode">
        <div id="ticketsKanban" class="kanban-container"></div><output id="result">WAIT</output>
        <script>(${installFixtures})();</script><script>${script}</script><script>(${exerciseBoard})();</script>
    `);
    const { stdout } = await promisify(execFile)(chrome, [
        '--headless', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
        '--disable-background-networking', '--window-size=1920,1080', '--virtual-time-budget=5000',
        '--user-data-dir=' + join(temp, 'profile'), '--dump-dom', pathToFileURL(page).href,
        ...(process.platform === 'linux' && process.getuid() === 0 ? ['--no-sandbox'] : []),
    ], { maxBuffer: 2_000_000, timeout: 30_000, windowsHide: true });
    assert.equal(stdout.match(/<output id="result">([^<]*)<\/output>/)?.[1], 'PASS');
    console.log('PASS: drag and auto-scroll, forced top, direct waiting, status rejection and confirmation, and position retry.');
} finally {
    assert.equal(dirname(resolve(temp)), resolve(tmpdir()));
    await rm(temp, { recursive: true, force: true, maxRetries: 3 });
}

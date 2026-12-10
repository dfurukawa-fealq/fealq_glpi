// ==================== KANBAN VIEW ====================
// Extraído de script.js pelo PLAN-20260703-013 (Fase 3.3) — carregado logo
// após script.js (e demais módulos) via <script> separado.

const KANBAN_COLUMNS = [
    { id: 'novo',        label: 'Aberto',                 status: 1, color: 'warning'  },
    { id: 'planejado',   label: 'Planejado',              status: 3, color: 'primary'  },
    { id: 'atendimento', label: 'Em Andamento',           status: 2, color: 'info'     },
    { id: 'pendente',    label: 'Pendente',               status: 4, color: 'danger'   },
    { id: 'solucionado', label: 'Solucionado',            status: 5, color: 'success'  },
    { id: 'fechado',     label: 'Fechado',                status: 6, color: 'muted'    },
];

let kanbanMoveBusy = false;
let kanbanMoveFeedback = { message: '', error: false, retry: null };

function kanbanTicketColumn(ticket) {
    // Problema/Manutenção têm status próprios (7-12) mapeados server-side para a
    // coluna equivalente via registry (PLAN-20260709-019 — kanban_status).
    const status = Number(ticket.kanban_status ?? ticket.status);
    const col = KANBAN_COLUMNS.find(c => c.status === status);
    return col ? col.id : null;
}

function isDashglpiKanbanTask(item) {
    return Number(item?.is_dashglpi_task) === 1 || item?.itemtype === 'dashglpi_task';
}

function kanbanPathParts(value) {
    return String(value || '')
        .split('>')
        .map(part => part.trim())
        .filter(Boolean);
}

function kanbanLastPathPart(value, fallback = '-') {
    const parts = kanbanPathParts(value);
    return parts.length ? parts[parts.length - 1] : fallback;
}

function kanbanCategoryChipsHtml(value) {
    const parts = kanbanPathParts(value);
    const chips = parts.length ? parts : ['Sem Categoria'];
    return `<div class="kanban-card-category-chips">${chips.map(part => `<span title="${escHtml(part)}">${escHtml(part)}</span>`).join('')}</div>`;
}

function kanbanSortKind(item) {
    if (isDashglpiKanbanTask(item)) return 1;
    return item.itemtype && item.itemtype !== 'ticket' ? -1 : 0;
}

function sortKanbanColumnCards(cards) {
    return [...cards].sort((a, b) => {
        const aKind = kanbanSortKind(a);
        const bKind = kanbanSortKind(b);
        const aPosition = a.kanban_position ?? Infinity;
        const bPosition = b.kanban_position ?? Infinity;
        if (aPosition !== bPosition) return aPosition - bPosition;
        if (aKind !== bKind) return aKind - bKind;
        if (aKind < 0) return 0;
        if (aKind === 1) {
            return Number(a.nseq || 0) - Number(b.nseq || 0) || Number(a.id) - Number(b.id);
        }
        return String(b.date || '').localeCompare(String(a.date || '')) || Number(a.id) - Number(b.id);
    });
}

function renderKanbanBoard() {
    const board = document.getElementById('ticketsKanban');
    if (!board) return;
    const scrollLeft = board.scrollLeft;
    const scrollByStatus = new Map([...board.querySelectorAll('.kanban-swimlane')].map(lane => [lane.dataset.status, lane.scrollTop]));

    const filtered = [
        ...filteredTicketsForCurrentFilters('ticketsKanbanSearch'),
        ...filteredKanbanTasksForCurrentFilters('ticketsKanbanSearch'),
    ];

    const visibleColumns = (DASHGLPI_IS_RESTRICTED_VIEW && !DASHGLPI_IS_HELPDESK_VIEW)
        ? KANBAN_COLUMNS.filter(c => c.id !== 'fechado')
        : KANBAN_COLUMNS;

    const grouped = {};
    visibleColumns.forEach(col => { grouped[col.id] = []; });
    filtered.forEach(ticket => {
        const colId = kanbanTicketColumn(ticket);
        if (colId && grouped[colId]) grouped[colId].push(ticket);
    });

    const taskLoadWarning = DashState.kanbanTasksLoadError
        ? `<div class="kanban-load-warning">${ticketLoadErrorHtml(DashState.kanbanTasksLoadError, 'data-kanban-tasks-retry')}</div>`
        : '';

    board.innerHTML = `${taskLoadWarning}<div class="kanban-board">${visibleColumns.map(col => {
        const cards = sortKanbanColumnCards(grouped[col.id] || []);
        return `
        <div class="kanban-column">
            <div class="kanban-column-header">
                <span class="kanban-col-title kanban-col-title-${Number(col.status)}">${escHtml(col.label)}</span>
                <div class="kanban-col-actions">
                    <span class="kanban-col-count">${cards.length}</span>
                    <button type="button" class="kanban-add-task-btn" data-kanban-add-status="${col.status}" title="Nova tarefa em ${escHtml(col.label)}" aria-label="Nova tarefa em ${escHtml(col.label)}">
                        <i class="fas fa-plus" aria-hidden="true"></i>
                    </button>
                </div>
            </div>
            <div class="kanban-swimlane" id="kanban-col-${col.id}" data-status="${col.status}" data-droppable="true">
                ${cards.map((t, index) => kanbanCardHtml(t, col, index + 1)).join('')}
                ${cards.length === 0 ? '<div class="kanban-empty">Vazio</div>' : ''}
            </div>
        </div>`;
    }).join('')}</div>
    <div class="kanban-move-feedback" hidden>
        <span role="status"></span>
        <button type="button" data-kanban-retry-position hidden>Tentar salvar a posição</button>
    </div>
    <dialog class="kanban-move-dialog" aria-labelledby="kanbanMoveTitle">
        <h2 id="kanbanMoveTitle"></h2>
        <form method="dialog"></form>
    </dialog>`;

    board.scrollLeft = scrollLeft;
    board.querySelectorAll('.kanban-swimlane').forEach(lane => {
        lane.scrollTop = scrollByStatus.get(lane.dataset.status) || 0;
    });
    renderKanbanMoveFeedback();
    initKanbanDragDrop(board);
    initKanbanMoveMenu(board);
    initKanbanCardActions();
}

function kanbanMoveButton(label) {
    return `<button type="button" class="kanban-move-button" data-kanban-move aria-haspopup="dialog"
        title="Mover" aria-label="Mover ${escHtml(label)}"><i class="fas fa-arrows-up-down-left-right" aria-hidden="true"></i></button>`;
}

function kanbanCardHtml(t, col, position) {
    if (isDashglpiKanbanTask(t)) {
        return kanbanTaskCardHtml(t, position);
    }

    const statusClass = `kanban-status-${Number(col?.status || t.kanban_status || t.status || 0)}`;
    const tech = t.technician_name && t.technician_name !== '-'
        ? escHtml(t.technician_name)
        : '<em style="opacity:.6">Sem técnico</em>';
    const entityFullLabel = t.entity_name || 'Entidade raiz';
    const entityDisplayLabel = kanbanLastPathPart(entityFullLabel, 'Entidade raiz');
    const categoryChips = kanbanCategoryChipsHtml(t.category || '');
    // Problema/Manutenção são somente leitura (Decisão 3): sem drag e sem ações.
    const isReadonlyRow = Number(t.readonly) === 1;
    const movable = !DASHGLPI_IS_RESTRICTED_VIEW && !isReadonlyRow;
    return `
    <div class="kanban-card kanban-glpi-card ${statusClass}" data-ticket-id="${t.id}" draggable="${movable}" data-kanban-key="${isReadonlyRow ? '' : `ticket:${Number(t.id)}`}" data-ticket-detail="${t.id}" data-itemtype="${escHtml(t.itemtype || 'ticket')}">
        <div class="kanban-card-header">
            <span class="kanban-card-id">#${t.id}</span>
            ${isReadonlyRow && t.status_label ? `<span class="kanban-card-sla" title="Status">${escHtml(t.status_label)}</span>` : ''}
            ${(!DASHGLPI_IS_RESTRICTED_VIEW && t.active_sla_kind) ? `<span class="kanban-card-sla is-${healthRiskBadgeClass(t.sla_status)}" title="SLA ${escHtml(t.active_sla_kind)}">
                <i class="fas fa-clock"></i> ${escHtml(t.active_sla_kind)} - ${formatSlaRemainingHhMm(t.seconds_left)} / ${formatSlaPercent(t.active_sla_percent)}
            </span>` : ''}
            ${Number(t.notification_failed) === 1 ? '<i class="fas fa-triangle-exclamation notification-failure-icon" title="Falha no envio da notificação"></i>' : ''}
            <span class="priority-dot priority-${t.priority}" title="Prioridade ${t.priority}"></span>
            ${movable ? kanbanMoveButton(`chamado #${Number(t.id)}`) : ''}
        </div>
        <p class="kanban-card-title">${escHtml(t.name || '')}</p>
        ${categoryChips}
        <div class="kanban-card-meta">
            <span title="${escHtml(entityFullLabel)}">${escHtml(entityDisplayLabel)}</span>
            <span>${escHtml(formatDateTime(t.date) || '-')}</span>
        </div>
        <div class="kanban-card-footer">
            <span class="kanban-card-tech">${tech}</span>
            ${isReadonlyRow ? '' : (DASHGLPI_IS_HELPDESK_VIEW ? `
            <div class="kanban-card-actions">
                ${renderSelfServiceActions(t)}
            </div>` : (DASHGLPI_IS_RESTRICTED_VIEW ? '' : `
            <div class="kanban-card-actions">
                <button data-take-ticket="${t.id}" title="Assumir chamado"><i class="fas fa-user-check"></i></button>
                <button data-assign-ticket="${t.id}" title="Atribuir técnico"><i class="fas fa-user-plus"></i></button>
            </div>`))}
        </div>
    </div>`;
}

function kanbanTaskCardHtml(t, position) {
    const owner = kanbanTaskOwnerLabel(t);
    const statusClass = `kanban-status-${Number(t.kanban_status || t.status || 1)}`;
    const entityFullLabel = t.entity_name || 'Entidade raiz';
    const entityDisplayLabel = kanbanLastPathPart(entityFullLabel, 'Entidade raiz');
    const categoryChips = kanbanCategoryChipsHtml(t.category || t.category_name || '');
    return `
    <div class="kanban-card kanban-task-card ${statusClass}" data-kanban-task-id="${Number(t.id)}" data-kanban-key="task:${Number(t.id)}" draggable="true">
        <div class="kanban-card-header">
            <button type="button" class="kanban-card-id kanban-task-detail-button" data-kanban-task-edit="${Number(t.id)}" aria-label="Editar tarefa #${Number(t.id)}">Tarefa #${Number(t.id)}</button>
            <span class="kanban-card-seq" title="Posição entre os itens visíveis">Seq ${position}</span>
            <span class="kanban-card-sla is-success" title="Tarefa interna DashGLPI">DashGLPI</span>
            ${Number(t.is_private || 0) === 1 ? '<span class="kanban-card-private" title="Tarefa privada"><i class="fas fa-lock" aria-hidden="true"></i></span>' : ''}
            <span class="priority-dot priority-${Number(t.priority) || 3}" title="Prioridade ${Number(t.priority) || 3}"></span>
            ${kanbanMoveButton(`tarefa #${Number(t.id)}`)}
        </div>
        <p class="kanban-card-title">${escHtml(t.name || '')}</p>
        ${categoryChips}
        <div class="kanban-card-meta">
            <span title="${escHtml(entityFullLabel)}">${escHtml(entityDisplayLabel)}</span>
            <span>${escHtml(formatDateTime(t.date) || '-')}</span>
        </div>
        <div class="kanban-card-footer">
            <span class="kanban-card-tech"><i class="fas fa-user-check" aria-hidden="true"></i> ${escHtml(owner)}</span>
        </div>
    </div>`;
}

function kanbanTaskOwnerLabel(task) {
    const owners = Array.isArray(task?.owners) ? task.owners : [];
    const names = owners
        .map(owner => String(owner?.name || '').trim())
        .filter(Boolean);
    if (!names.length) return task.owner_name || task.technician_name || '-';
    if (names.length <= 2) return names.join(', ');
    return `${names.slice(0, 2).join(', ')} +${names.length - 2}`;
}

function kanbanLaneCards(lane) {
    return [...lane.querySelectorAll('.kanban-card[data-kanban-key]:not([data-kanban-key=""])')];
}

function kanbanDropPosition(lane, card, clientY, header) {
    const forceTop = Boolean(card.dataset.kanbanTaskId) && card.parentElement !== lane;
    if (forceTop) return { lane, side: 'end', anchor: null, forceTop };

    const cards = kanbanLaneCards(lane).filter(item => item !== card);
    let start = 0;
    let end = cards.length;
    while (!header && start < end) {
        const middle = Math.floor((start + end) / 2);
        const rect = cards[middle].getBoundingClientRect();
        if (clientY < rect.top + rect.height / 2) end = middle;
        else start = middle + 1;
    }
    const before = cards[start];
    if (before) return { lane, side: 'before', anchor: before, header };
    const last = cards.at(-1);
    return { lane, side: last ? 'after' : 'end', anchor: last || null, header };
}

function kanbanScrollStep(pointer, start, end) {
    if (pointer < start || pointer > end || end <= start) return 0;
    const edge = Math.min(52, (end - start) / 3);
    if (pointer < start + edge) return -Math.ceil(18 * (start + edge - pointer) / edge);
    if (pointer > end - edge) return Math.ceil(18 * (pointer - end + edge) / edge);
    return 0;
}

function initKanbanDragDrop(board) {
    const surface = board.querySelector('.kanban-board');
    let card = null;
    let pointer = null;
    let position = null;
    let frame = 0;

    function mark(next) {
        if (position?.lane === next?.lane && position?.anchor === next?.anchor && position?.side === next?.side) return;
        position?.lane.classList.remove('drag-over', 'kanban-drop-at-top');
        position?.anchor?.classList.remove('kanban-drop-before', 'kanban-drop-after');
        position = next;
        if (!position) return;
        position.lane.classList.add('drag-over');
        if (position.anchor) position.anchor.classList.add(`kanban-drop-${position.side}`);
        else position.lane.classList.add('kanban-drop-at-top');
    }

    function targetAt(x, y) {
        const element = document.elementFromPoint(x, y);
        const column = element?.closest('.kanban-column');
        if (!surface.contains(column)) return null;
        return kanbanDropPosition(column.querySelector('.kanban-swimlane'), card, y, element.closest('.kanban-column-header'));
    }

    function stop() {
        cancelAnimationFrame(frame);
        mark(null);
        frame = 0;
        pointer = null;
        surface.classList.remove('is-dragging-card');
        if (card) {
            card.classList.remove('is-dragging');
            const dragged = card;
            setTimeout(() => { delete dragged.dataset.kanbanJustDragged; }, 0);
        }
        card = null;
    }

    function updateDrag() {
        frame = 0;
        if (!card || !surface.isConnected) return stop();
        if (!pointer) return;
        const { x, y } = pointer;
        const rect = board.getBoundingClientRect();
        board.scrollLeft += kanbanScrollStep(x, rect.left, rect.left + board.clientWidth);
        const next = targetAt(x, y);
        if (next?.forceTop || next?.header) {
            next.lane.scrollTop = 0;
        } else if (next) {
            const bounds = next.lane.getBoundingClientRect();
            if (y >= bounds.top) next.lane.scrollTop += kanbanScrollStep(y, bounds.top, bounds.bottom);
        }
        mark(next?.header || next?.forceTop ? next : targetAt(x, y));
        frame = requestAnimationFrame(updateDrag);
    }

    surface.addEventListener('dragstart', event => {
        const source = event.target.closest('.kanban-card[draggable="true"]');
        if (!source || kanbanMoveBusy || event.target.closest('button, a')) {
            event.preventDefault();
            return;
        }
        card = source;
        card.dataset.kanbanJustDragged = '1';
        card.classList.add('is-dragging');
        surface.classList.add('is-dragging-card');
        event.dataTransfer.setData('text/plain', card.dataset.kanbanKey);
        event.dataTransfer.effectAllowed = 'move';
    });
    surface.addEventListener('dragend', stop);
    surface.addEventListener('click', event => {
        if (event.target.closest('[data-kanban-just-dragged]')) {
            event.preventDefault();
            event.stopPropagation();
        }
    }, true);
    surface.addEventListener('dragover', event => {
        if (!card) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = event.target.closest('.kanban-column') ? 'move' : 'none';
        pointer = { x: event.clientX, y: event.clientY };
        if (!frame) frame = requestAnimationFrame(updateDrag);
    });
    surface.addEventListener('dragleave', event => {
        if (board.contains(event.relatedTarget)) return;
        const rect = board.getBoundingClientRect();
        if (event.clientX > rect.left && event.clientX < rect.right && event.clientY > rect.top && event.clientY < rect.bottom) return;
        pointer = null;
        mark(null);
    });
    surface.addEventListener('drop', event => {
        if (!card) return;
        event.preventDefault();
        const target = targetAt(event.clientX, event.clientY);
        const source = card;
        stop();
        if (target) moveKanbanItem(source, target);
    });
}

function initKanbanMoveMenu(board) {
    const dialog = board.querySelector('.kanban-move-dialog');
    const form = dialog.querySelector('form');
    let card = null;
    board.querySelector('.kanban-board').addEventListener('click', event => {
        const button = event.target.closest('[data-kanban-move]');
        if (!button || kanbanMoveBusy) return;
        card = button.closest('.kanban-card');
        const lane = card.parentElement;
        const cards = kanbanLaneCards(lane);
        const index = cards.indexOf(card);
        dialog.querySelector('h2').textContent = button.getAttribute('aria-label');
        const destinations = [...board.querySelectorAll('.kanban-swimlane')].filter(target => target !== lane);
        form.innerHTML = `
            <button type="button" data-kanban-menu-side="before" ${index === 0 ? 'disabled' : ''}>Subir</button>
            <button type="button" data-kanban-menu-side="after" ${index === cards.length - 1 ? 'disabled' : ''}>Descer</button>
            ${destinations.map(target => {
                const status = Number(target.dataset.status);
                const column = KANBAN_COLUMNS.find(entry => entry.status === status);
                return `<button type="button" data-kanban-menu-status="${status}">Mover para ${escHtml(column.label)}</button>`;
            }).join('')}
            <button type="submit">Cancelar</button>`;
        dialog.showModal();
    });
    form.addEventListener('click', event => {
        const button = event.target.closest('[data-kanban-menu-side], [data-kanban-menu-status]');
        if (!button || !card) return;
        const sourceLane = card.parentElement;
        const side = button.dataset.kanbanMenuSide;
        const cards = kanbanLaneCards(sourceLane);
        const lane = side ? sourceLane : board.querySelector(`.kanban-swimlane[data-status="${button.dataset.kanbanMenuStatus}"]`);
        const anchor = side ? cards[cards.indexOf(card) + (side === 'before' ? -1 : 1)] : null;
        dialog.close();
        moveKanbanItem(card, { lane, side: side || 'end', anchor }, true);
    });
    board.querySelector('[data-kanban-retry-position]').addEventListener('click', () => {
        const move = kanbanMoveFeedback.retry;
        if (move && !kanbanMoveBusy) runKanbanMove(move, true);
    });
}

function initKanbanCardActions() {
    document.querySelectorAll('#ticketsKanban [data-kanban-task-id]').forEach(card => {
        card.addEventListener('click', event => {
            if (event.target.closest('button:not([data-kanban-task-edit]), a')) return;
            openKanbanTaskEditModal(Number(card.dataset.kanbanTaskId));
        });
    });

    if (!DASHGLPI_IS_RESTRICTED_VIEW) {
        document.querySelectorAll('#ticketsKanban [data-take-ticket]').forEach(btn => {
            btn.addEventListener('click', () => takeKanbanTicket(Number(btn.dataset.takeTicket)));
        });

        document.querySelectorAll('#ticketsKanban [data-assign-ticket]').forEach(btn => {
            btn.addEventListener('click', e => {
                e.stopPropagation();
                openTicketDetailModal(Number(btn.dataset.assignTicket), { focus: 'actors', trigger: btn });
            });
        });
    }

    document.querySelectorAll('#ticketsKanban [data-kanban-add-status]').forEach(btn => {
        btn.addEventListener('click', e => {
            e.stopPropagation();
            openKanbanTaskCreateModal(Number(btn.dataset.kanbanAddStatus) || 1);
        });
    });
}

function setKanbanTaskModalMode(mode, status = 1) {
    const title = document.getElementById('kanbanTaskModalTitle');
    const submit = document.getElementById('kanbanTaskSubmit');
    const submitIcon = document.getElementById('kanbanTaskSubmitIcon');
    const taskId = document.getElementById('kanbanTaskId');
    const statusInput = document.getElementById('kanbanTaskStatus');
    const statusLabel = document.getElementById('kanbanTaskStatusLabel');
    const conversion = document.getElementById('kanbanTaskConvert');
    const conversionHint = document.getElementById('kanbanTaskConversionHint');
    const column = KANBAN_COLUMNS.find(col => Number(col.status) === Number(status)) || KANBAN_COLUMNS[0];

    DashState.kanbanTaskModalMode = mode === 'edit' ? 'edit' : 'create';
    DashState.kanbanTaskCreateStatus = Number(column.status) || 1;
    DashState.kanbanTaskConversion = null;
    if (conversion) conversion.hidden = true;
    if (conversionHint) conversionHint.hidden = true;
    if (title) title.textContent = mode === 'edit' ? 'Editar Tarefa' : 'Nova Tarefa';
    if (submit) submit.setAttribute('aria-label', mode === 'edit' ? 'Salvar' : 'Criar Tarefa');
    if (submitIcon) submitIcon.className = mode === 'edit' ? 'fas fa-save' : 'fas fa-plus';
    if (taskId && mode !== 'edit') taskId.value = '';
    if (statusInput) statusInput.value = String(DashState.kanbanTaskCreateStatus);
    if (statusLabel) statusLabel.textContent = column.label;
}

function openKanbanTaskCreateModal(status) {
    const modal = document.getElementById('kanbanTaskModal');
    const form = document.getElementById('kanbanTaskForm');
    const statusMessage = document.getElementById('kanbanTaskFormStatus');
    if (!modal || !form || DashState.kanbanTaskWriting) return;

    form.reset();
    setKanbanTaskModalMode('create', status);
    if (statusMessage) {
        statusMessage.textContent = '';
        statusMessage.className = 'admin-status';
    }
    modal.hidden = false;
    resetKanbanTaskOwner();
    loadKanbanTaskEntityOptions();
    loadKanbanTaskOwnerOptions();
    setTimeout(() => form.elements.name?.focus(), 50);
}

async function openKanbanTaskEditModal(taskId) {
    const modal = document.getElementById('kanbanTaskModal');
    const form = document.getElementById('kanbanTaskForm');
    const statusMessage = document.getElementById('kanbanTaskFormStatus');
    if (!modal || !form || !taskId || DashState.kanbanTaskWriting) return;

    form.reset();
    setKanbanTaskModalMode('edit', 1);
    document.getElementById('kanbanTaskId').value = String(taskId);
    if (statusMessage) {
        statusMessage.textContent = 'Carregando tarefa...';
        statusMessage.className = 'admin-status';
    }
    modal.hidden = false;
    resetKanbanTaskOwner();
    await Promise.all([
        loadKanbanTaskOwnerOptions(),
        loadKanbanTaskEntityOptions(),
    ]);

    try {
        const data = await dashglpiPostForm(`${PLUGIN_ROOT}/ajax/kanban_tasks.php`, {
            action: 'detail',
            task_id: String(taskId),
        }, 'Erro de conexão ao consultar tarefa.');
        if (modal.hidden || Number(form.elements.task_id.value) !== Number(taskId)) return;
        if (!data.ok) throw new Error(data.error || 'Não foi possível consultar a tarefa.');
        fillKanbanTaskForm(data.task || {});
        if (statusMessage) {
            statusMessage.textContent = '';
            statusMessage.className = 'admin-status';
        }
        setTimeout(() => form.elements.name?.focus(), 50);
    } catch (error) {
        if (modal.hidden || Number(form.elements.task_id.value) !== Number(taskId)) return;
        if (statusMessage) {
            statusMessage.textContent = error.message || 'Erro ao consultar tarefa.';
            statusMessage.className = 'admin-status error';
        } else {
            alert(error.message);
        }
    }
}

function fillKanbanTaskForm(task) {
    const form = document.getElementById('kanbanTaskForm');
    if (!form) return;
    setKanbanTaskModalMode('edit', Number(task.status || task.kanban_status || 1));
    document.getElementById('kanbanTaskId').value = String(Number(task.id) || '');
    form.elements.name.value = task.name || '';
    form.elements.content.value = task.content || '';
    form.elements.priority.value = String(Number(task.priority) || 3);
    form.elements.status.value = String(Number(task.status || task.kanban_status || 1));
    if (form.elements.is_private) form.elements.is_private.checked = Number(task.is_private || 0) === 1;
    setKanbanTaskEntity(Number(task.entities_id || 0));
    setKanbanTaskOwners(
        Array.isArray(task.owners) && task.owners.length
            ? task.owners
            : [{ id: Number(task.owner_users_id || 0), name: task.owner_name || task.technician_name || '-' }],
        false
    );
    setupKanbanTaskConversion(form, task);
}

async function loadKanbanTaskEntityOptions() {
    const hidden = document.getElementById('kanbanTaskEntity');
    if (!hidden) return;

    if (Array.isArray(DashState.kanbanTaskEntities) && DashState.kanbanTaskEntities.length) {
        selectKanbanTaskEntity(Number(hidden.value || DashState.kanbanTaskDefaultEntityId || 0), false);
        return;
    }

    try {
        const params = new URLSearchParams({ action: 'catalog' });
        const data = typeof dashglpiFetchJson === 'function'
            ? await dashglpiFetchJson(`${PLUGIN_ROOT}/ajax/ticket_create.php?${params.toString()}`, {}, 'Erro de conexão ao carregar entidades.')
            : await fetch(`${PLUGIN_ROOT}/ajax/ticket_create.php?${params.toString()}`, { headers: { 'Accept': 'application/json' } }).then(response => response.json());
        if (!data?.ok) throw new Error(data?.error || 'Erro ao carregar entidades.');
        const catalog = data.catalog || {};
        DashState.kanbanTaskEntities = Array.isArray(catalog.entities) ? catalog.entities : [];
        DashState.kanbanTaskDefaultEntityId = Number(catalog.selected_entity_id ?? catalog.default_entity_id ?? 0);
        selectKanbanTaskEntity(Number(hidden.value || DashState.kanbanTaskDefaultEntityId || 0), false);
    } catch (error) {
        console.error('Error loading task entities:', error);
        DashState.kanbanTaskEntities = [{ id: 0, label: 'Entidade raiz' }];
        selectKanbanTaskEntity(0, false);
    }
}

function kanbanTaskEntityLabel(entity) {
    return String(entity?.label || entity?.completename || entity?.name || 'Entidade');
}

function normalizeKanbanEntityTerm(value) {
    return String(value || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
}

function kanbanTaskEntityOption(entityId) {
    const entities = Array.isArray(DashState.kanbanTaskEntities) && DashState.kanbanTaskEntities.length
        ? DashState.kanbanTaskEntities
        : [{ id: 0, label: 'Entidade raiz' }];
    return entities.find(entity => Number(entity?.id || 0) === Number(entityId))
        || entities.find(entity => Number(entity?.id || 0) === Number(DashState.kanbanTaskDefaultEntityId || 0))
        || entities[0]
        || { id: 0, label: 'Entidade raiz' };
}

function renderKanbanTaskEntityOptions(query = '', open = false) {
    const box = document.getElementById('kanbanTaskEntityOptions');
    const input = document.getElementById('kanbanTaskEntitySearch');
    const hidden = document.getElementById('kanbanTaskEntity');
    if (!box || !input || !hidden) return;

    const terms = normalizeKanbanEntityTerm(query).split(/\s+/).filter(Boolean);
    const entities = Array.isArray(DashState.kanbanTaskEntities) ? DashState.kanbanTaskEntities : [];
    const filtered = entities
        .filter(entity => {
            if (!terms.length) return true;
            const haystack = normalizeKanbanEntityTerm([
                entity?.label,
                entity?.completename,
                entity?.name,
            ].join(' '));
            return terms.every(term => haystack.includes(term));
        })
        .slice(0, 60);

    if (!filtered.length) {
        box.innerHTML = '<div class="ticket-create-combobox-empty">Nenhum resultado encontrado.</div>';
    } else {
        const selectedValue = String(hidden.value || '0');
        box.innerHTML = filtered.map(entity => {
            const value = String(Number(entity.id || 0));
            const active = value === selectedValue ? ' is-selected' : '';
            return `<button type="button" class="ticket-create-combobox-option${active}" role="option" data-kanban-entity-id="${escHtml(value)}">${escHtml(kanbanTaskEntityLabel(entity))}</button>`;
        }).join('');
    }

    box.hidden = !open;
    input.setAttribute('aria-expanded', open ? 'true' : 'false');
}

function selectKanbanTaskEntity(entityId, close = true) {
    const hidden = document.getElementById('kanbanTaskEntity');
    const input = document.getElementById('kanbanTaskEntitySearch');
    if (!hidden || !input) return;
    const option = kanbanTaskEntityOption(entityId);
    hidden.value = String(Number(option?.id || 0));
    input.value = kanbanTaskEntityLabel(option);
    renderKanbanTaskEntityOptions(input.value, false);
    if (close) closeKanbanTaskEntityOptions();
}

function closeKanbanTaskEntityOptions() {
    const box = document.getElementById('kanbanTaskEntityOptions');
    const input = document.getElementById('kanbanTaskEntitySearch');
    if (box) box.hidden = true;
    if (input) input.setAttribute('aria-expanded', 'false');
}

function commitKanbanTaskEntityText() {
    const input = document.getElementById('kanbanTaskEntitySearch');
    if (!input) return;
    const typed = normalizeKanbanEntityTerm(input.value || '');
    const exact = (DashState.kanbanTaskEntities || []).find(entity => normalizeKanbanEntityTerm(kanbanTaskEntityLabel(entity)) === typed);
    if (exact) {
        selectKanbanTaskEntity(Number(exact.id || 0), false);
    }
}

function setKanbanTaskEntity(entityId) {
    selectKanbanTaskEntity(Number(entityId) || 0, false);
}

function closeKanbanTaskCreateModal() {
    const modal = document.getElementById('kanbanTaskModal');
    if (modal && !DashState.kanbanTaskWriting) modal.hidden = true;
}

function initKanbanTaskModal() {
    const modal = document.getElementById('kanbanTaskModal');
    const form = document.getElementById('kanbanTaskForm');
    if (!modal || !form || modal.dataset.bound === '1') return;
    modal.dataset.bound = '1';

    modal.querySelectorAll('[data-kanban-task-close]').forEach(button => {
        button.addEventListener('click', closeKanbanTaskCreateModal);
    });
    form.addEventListener('submit', async event => {
        event.preventDefault();
        await saveKanbanTask(form);
    });
    document.getElementById('kanbanTaskConvert')?.addEventListener('click', () => convertKanbanTask(form));

    const ownerSearch = document.getElementById('kanbanTaskOwnerSearch');
    ownerSearch?.addEventListener('input', () => renderKanbanTaskOwnerOptions(true));
    ownerSearch?.addEventListener('focus', () => renderKanbanTaskOwnerOptions(true));
    ownerSearch?.addEventListener('keydown', event => {
        if (event.key !== 'Enter') return;
        const first = document.querySelector('#kanbanTaskOwnerOptions [data-kanban-owner-id]');
        if (!first) return;
        event.preventDefault();
        selectKanbanTaskOwner(Number(first.dataset.kanbanOwnerId), first.dataset.kanbanOwnerName || '');
    });
    document.getElementById('kanbanTaskOwnerTags')?.addEventListener('click', event => {
        const button = event.target.closest('[data-kanban-owner-remove]');
        if (!button) return;
        event.preventDefault();
        removeKanbanTaskOwner(Number(button.dataset.kanbanOwnerRemove || 0));
    });
    document.getElementById('kanbanTaskOwnerOptions')?.addEventListener('click', event => {
        const option = event.target.closest('[data-kanban-owner-id]');
        if (!option) return;
        selectKanbanTaskOwner(Number(option.dataset.kanbanOwnerId), option.dataset.kanbanOwnerName || '');
    });

    const entityInput = document.getElementById('kanbanTaskEntitySearch');
    const entityOptions = document.getElementById('kanbanTaskEntityOptions');
    entityInput?.addEventListener('focus', () => renderKanbanTaskEntityOptions(entityInput.value || '', true));
    entityInput?.addEventListener('input', () => renderKanbanTaskEntityOptions(entityInput.value || '', true));
    entityInput?.addEventListener('keydown', event => {
        if (event.key === 'Escape') {
            closeKanbanTaskEntityOptions();
            return;
        }
        if (event.key !== 'Enter') return;
        const first = entityOptions?.querySelector('[data-kanban-entity-id]');
        if (!first) return;
        event.preventDefault();
        selectKanbanTaskEntity(Number(first.dataset.kanbanEntityId || 0), true);
    });
    entityOptions?.addEventListener('mousedown', event => {
        const option = event.target.closest('[data-kanban-entity-id]');
        if (!option) return;
        event.preventDefault();
        selectKanbanTaskEntity(Number(option.dataset.kanbanEntityId || 0), true);
    });
    document.getElementById('kanbanTaskEntityToggle')?.addEventListener('click', () => renderKanbanTaskEntityOptions('', true));

    document.addEventListener('click', event => {
        if (event.target.closest('.kanban-task-owner-field')) return;
        const options = document.getElementById('kanbanTaskOwnerOptions');
        if (options) options.hidden = true;
    });
    document.addEventListener('click', event => {
        if (event.target.closest('[data-kanban-task-entity-combobox]')) return;
        closeKanbanTaskEntityOptions();
    });
}

function normalizeKanbanOwnerTerm(value) {
    return String(value || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
}

function kanbanCurrentUserOwner() {
    return {
        id: Number(typeof DASHGLPI_CURRENT_USER_ID !== 'undefined' ? DASHGLPI_CURRENT_USER_ID : 0),
        name: String(typeof DASHGLPI_CURRENT_USER_DISPLAY !== 'undefined' ? DASHGLPI_CURRENT_USER_DISPLAY : 'usuário atual'),
    };
}

function resetKanbanTaskOwner() {
    const current = kanbanCurrentUserOwner();
    setKanbanTaskOwners([current], false);
}

async function loadKanbanTaskOwnerOptions() {
    if (Array.isArray(DashState.techniciansCacheGlobal) && DashState.techniciansCacheGlobal.length) {
        renderKanbanTaskOwnerOptions(false);
        return;
    }

    try {
        const response = await fetch(`${dashboardDataUrl('technicians_list')}`, { headers: { 'Accept': 'application/json' } });
        const data = await response.json();
        if (!response.ok) throw new Error(data?.error || 'Erro ao carregar responsáveis.');
        DashState.techniciansCacheGlobal = Array.isArray(data) ? data : [];
        renderKanbanTaskOwnerOptions(false);
    } catch (error) {
        console.error('Error loading task owners:', error);
        DashState.techniciansCacheGlobal = [kanbanCurrentUserOwner()];
    }
}

function renderKanbanTaskOwnerOptions(open = true) {
    const input = document.getElementById('kanbanTaskOwnerSearch');
    const box = document.getElementById('kanbanTaskOwnerOptions');
    if (!input || !box) return;

    const selectedIds = new Set(kanbanSelectedTaskOwners().map(owner => Number(owner.id || 0)));
    const current = kanbanCurrentUserOwner();
    const optionsById = new Map();
    if (current.id > 0) optionsById.set(current.id, current);
    (DashState.techniciansCacheGlobal || []).forEach(user => {
        const id = Number(user.id || 0);
        if (id > 0) optionsById.set(id, { id, name: user.name || user.label || user.display || `Usuário #${id}` });
    });

    const terms = normalizeKanbanOwnerTerm(input.value).split(/\s+/).filter(Boolean);
    const filtered = Array.from(optionsById.values())
        .filter(user => !selectedIds.has(user.id))
        .filter(user => {
            if (!terms.length) return true;
            const haystack = normalizeKanbanOwnerTerm(user.name);
            return terms.every(term => haystack.includes(term));
        })
        .slice(0, 50);

    box.innerHTML = filtered.length
        ? filtered.map(user => `<button type="button" data-kanban-owner-id="${Number(user.id)}" data-kanban-owner-name="${escHtml(user.name)}"><i class="fas fa-user" aria-hidden="true"></i><span>${escHtml(user.name)}</span></button>`).join('')
        : '<div class="attendance-actor-empty">Nenhum responsável encontrado.</div>';
    box.hidden = !open;
}

function selectKanbanTaskOwner(userId, userName, clearSearch = true) {
    const selected = kanbanSelectedTaskOwners();
    const id = Number(userId) || 0;
    if (id > 0 && !selected.some(owner => Number(owner.id) === id)) {
        selected.push({ id, name: userName || `Usuário #${id}` });
    }
    setKanbanTaskOwners(selected, clearSearch);
}

function removeKanbanTaskOwner(userId) {
    const selected = kanbanSelectedTaskOwners().filter(owner => Number(owner.id) !== Number(userId));
    setKanbanTaskOwners(selected.length ? selected : [kanbanCurrentUserOwner()]);
}

function kanbanSelectedTaskOwners() {
    if (!Array.isArray(DashState.kanbanTaskSelectedOwners)) {
        DashState.kanbanTaskSelectedOwners = [];
    }
    return DashState.kanbanTaskSelectedOwners;
}

function setKanbanTaskOwners(owners, clearSearch = true) {
    const current = kanbanCurrentUserOwner();
    const normalized = [];
    (Array.isArray(owners) ? owners : []).forEach(owner => {
        const id = Number(owner?.id || owner?.users_id || 0);
        if (id <= 0 || normalized.some(item => item.id === id)) return;
        normalized.push({ id, name: String(owner?.name || owner?.label || owner?.display || `Usuário #${id}`) });
    });
    if (!normalized.length && current.id > 0) {
        normalized.push(current);
    }

    DashState.kanbanTaskSelectedOwners = normalized;
    const primary = normalized[0] || { id: 0, name: '' };
    const hidden = document.getElementById('kanbanTaskOwnerId');
    const hiddenList = document.getElementById('kanbanTaskOwnerIds');
    const tags = document.getElementById('kanbanTaskOwnerTags');
    const input = document.getElementById('kanbanTaskOwnerSearch');
    const options = document.getElementById('kanbanTaskOwnerOptions');
    if (hidden) hidden.value = String(Number(primary.id) || 0);
    if (hiddenList) hiddenList.value = normalized.map(owner => Number(owner.id)).join(',');
    if (tags) {
        tags.querySelectorAll('[data-kanban-owner-tag]').forEach(tag => tag.remove());
        normalized.forEach(owner => {
            const tag = document.createElement('span');
            tag.className = 'attendance-actor-tag';
            tag.dataset.kanbanOwnerTag = '1';
            tag.innerHTML = `<i class="fas fa-user" aria-hidden="true"></i><span></span>${
                normalized.length > 1
                    ? `<button type="button" data-kanban-owner-remove="${Number(owner.id)}" aria-label="Remover responsável">&times;</button>`
                    : ''
            }`;
            const label = tag.querySelector('span');
            if (label) label.textContent = owner.name || `Usuário #${Number(owner.id) || 0}`;
            tags.insertBefore(tag, input || null);
        });
    }
    if (clearSearch && input) input.value = '';
    if (options) options.hidden = true;
    renderKanbanTaskOwnerOptions(false);
}

function kanbanTaskFormFields(form) {
    const formData = new FormData(form);
    return {
        name: formData.get('name') || '',
        content: formData.get('content') || '',
        entities_id: formData.get('entities_id') || '0',
        is_private: form.elements.is_private?.checked ? '1' : '0',
        priority: formData.get('priority') || '3',
        status: formData.get('status') || String(DashState.kanbanTaskCreateStatus || 1),
        owner_users_id: formData.get('owner_users_id') || String(typeof DASHGLPI_CURRENT_USER_ID !== 'undefined' ? DASHGLPI_CURRENT_USER_ID : 0),
        owner_user_ids: JSON.stringify(kanbanSelectedTaskOwners().map(owner => Number(owner.id)).filter(id => id > 0)),
    };
}

function setupKanbanTaskConversion(form, task) {
    const button = document.getElementById('kanbanTaskConvert');
    const hint = document.getElementById('kanbanTaskConversionHint');
    if (!button || !hint || !Number(task.revision)) return;

    const fields = kanbanTaskFormFields(form);
    DashState.kanbanTaskConversion = {
        revision: Number(task.revision),
        savedFields: JSON.stringify(fields),
        entityText: document.getElementById('kanbanTaskEntitySearch')?.value,
    };
    let message = '';
    if (Number(task.is_private) === 1) {
        message = 'Desmarque “Privada” e salve a tarefa para converter.';
    } else if (!fields.content.trim()) {
        message = 'Preencha e salve a descrição para converter.';
    }
    hint.textContent = message;
    hint.hidden = !message;
    button.disabled = Boolean(message);
    button.hidden = false;
}

function setKanbanTaskFormStatus(message, type = '') {
    const status = document.getElementById('kanbanTaskFormStatus');
    if (!status) return;
    status.textContent = message;
    status.className = type ? `admin-status ${type}` : 'admin-status';
}

function lockKanbanTaskForm(form) {
    DashState.kanbanTaskWriting = true;
    const controls = Array.from(form.elements).filter(control => !control.disabled && control.type !== 'hidden');
    controls.forEach(control => { control.disabled = true; });
    return () => {
        controls.forEach(control => { control.disabled = false; });
        DashState.kanbanTaskWriting = false;
    };
}

function confirmKanbanTaskConversion() {
    const dialog = document.getElementById('kanbanTaskConfirmDialog');
    if (!dialog || dialog.open) return Promise.resolve(false);

    return new Promise(resolve => {
        const finish = event => {
            event.preventDefault();
            dialog.removeEventListener('submit', finish);
            dialog.removeEventListener('cancel', finish);
            dialog.close();
            resolve(event.submitter?.value === 'convert');
        };
        dialog.addEventListener('submit', finish);
        dialog.addEventListener('cancel', finish);
        dialog.showModal();
    });
}

async function convertKanbanTask(form) {
    const conversion = DashState.kanbanTaskConversion;
    const taskId = Number(form.elements.task_id.value);
    if (!conversion || !taskId || DashState.kanbanTaskWriting) return;

    commitKanbanTaskEntityText();
    const fields = kanbanTaskFormFields(form);
    if (fields.is_private === '1') {
        setKanbanTaskFormStatus('Desmarque “Privada” e salve a tarefa antes de converter.', 'error');
        return;
    }
    if (JSON.stringify(fields) !== conversion.savedFields || document.getElementById('kanbanTaskEntitySearch')?.value !== conversion.entityText) {
        setKanbanTaskFormStatus('Salve as alterações da tarefa antes de converter.', 'error');
        return;
    }
    if (!await confirmKanbanTaskConversion() || DashState.kanbanTaskConversion !== conversion || DashState.kanbanTaskWriting) return;

    const unlock = lockKanbanTaskForm(form);
    setKanbanTaskFormStatus('Convertendo tarefa em chamado...');
    try {
        const data = await dashglpiPostForm(`${PLUGIN_ROOT}/ajax/kanban_tasks.php`, {
            action: 'convert_to_ticket',
            task_id: String(taskId),
            revision: String(conversion.revision),
        }, 'Erro de conexão ao converter. Tente novamente para recuperar o chamado caso ele já tenha sido criado.');
        if (!data?.ok || !Number(data.ticket?.id)) throw new Error(data?.error || 'O GLPI não retornou o chamado da conversão. Tente novamente.');
    } catch (error) {
        setKanbanTaskFormStatus(error.message, 'error');
        return;
    } finally {
        unlock();
    }

    closeKanbanTaskCreateModal();
    DashState.kanbanTasksGlobal = (DashState.kanbanTasksGlobal || []).filter(task => Number(task.id) !== taskId);
    document.getElementById('ticketsKanbanSearch')?.focus({ preventScroll: true });
    renderKanbanBoard();
    await loadTicketLists();
}

async function saveKanbanTask(form) {
    if (DashState.kanbanTaskWriting) return;
    const mode = DashState.kanbanTaskModalMode === 'edit' ? 'edit' : 'create';
    const taskId = Number(form.elements.task_id.value);
    if (mode === 'edit' && !taskId) return;
    commitKanbanTaskEntityText();
    const fields = kanbanTaskFormFields(form);
    const unlock = lockKanbanTaskForm(form);
    setKanbanTaskFormStatus(mode === 'edit' ? 'Salvando tarefa...' : 'Criando tarefa...');

    try {
        const data = await dashglpiPostForm(
            `${PLUGIN_ROOT}/ajax/kanban_tasks.php`,
            { ...fields, action: mode === 'edit' ? 'update' : 'create', task_id: String(taskId || '') },
            mode === 'edit' ? 'Erro de conexão ao salvar tarefa.' : 'Erro de conexão ao criar tarefa.'
        );
        if (!data.ok) throw new Error(data.error || (mode === 'edit' ? 'Não foi possível salvar a tarefa.' : 'Não foi possível criar a tarefa.'));
    } catch (error) {
        setKanbanTaskFormStatus(error.message, 'error');
        return;
    } finally {
        unlock();
    }
    closeKanbanTaskCreateModal();
    await loadKanbanTasks();
    renderKanbanBoard();
}

async function updateKanbanTaskStatus(taskId, newStatus) {
    try {
        const data = await dashglpiPostForm(`${PLUGIN_ROOT}/ajax/kanban_tasks.php`, {
            action: 'update_status',
            task_id: String(taskId),
            status: String(newStatus),
        }, 'Erro de conexão ao mover tarefa.');
        if (!data.ok) throw new Error(data.error || 'Não foi possível mover a tarefa.');
        await loadKanbanTasks();
        renderKanbanBoard();
    } catch (error) {
        await loadKanbanTasks();
        renderKanbanBoard();
        alert(error.message);
    }
}

function renderKanbanMoveFeedback() {
    const feedback = document.querySelector('#ticketsKanban .kanban-move-feedback');
    if (!feedback) return;
    const { message, error, retry } = kanbanMoveFeedback;
    feedback.hidden = !message;
    feedback.classList.toggle('is-error', error);
    feedback.classList.toggle('kanban-move-announcement', !error && !kanbanMoveBusy);
    feedback.querySelector('[role="status"]').textContent = message;
    const button = feedback.querySelector('button');
    button.hidden = !retry;
    button.disabled = kanbanMoveBusy;
}

function setKanbanMoveFeedback(message, error = false, retry = null) {
    kanbanMoveFeedback = { message, error, retry };
    renderKanbanMoveFeedback();
}

function moveKanbanItem(card, { lane, side, anchor }, restoreFocus = false) {
    if (kanbanMoveBusy || !lane) return;
    const key = card.dataset.kanbanKey;
    const [type, id] = key.split(':');
    const from = Number(card.parentElement.dataset.status);
    const status = Number(lane.dataset.status);
    if (from === status) {
        const cards = kanbanLaneCards(lane);
        const index = cards.indexOf(card);
        const remaining = cards.filter(item => item !== card);
        const newIndex = anchor ? remaining.indexOf(anchor) + Number(side === 'after') : remaining.length;
        if (index === newIndex) return;
    }
    const [anchorType, anchorId] = anchor?.dataset.kanbanKey.split(':') || [];
    const move = { key, restoreFocus, fields: {
        action: 'place', item_type: type, item_id: id, from_status: from, status, side,
        ...(anchor ? { anchor_type: anchorType, anchor_id: anchorId } : {}),
    } };

    if (type === 'ticket' && from !== status && [5, 6].includes(status)) {
        openTicketDetailModal(Number(id), {
            inline: true, attendanceStatus: status, kanbanFromStatus: from,
            trigger: card.querySelector('[data-kanban-move]'),
            onStatusSaved: async savedStatus => {
                if (savedStatus !== status) return false;
                const placed = await runKanbanMove(move, true);
                return { error: !placed && 'O status foi alterado. Feche o chamado para tentar salvar a posição no Kanban.' };
            },
        });
        return;
    }
    runKanbanMove(move);
}

async function runKanbanMove(move, statusConfirmed = false) {
    const { fields, key, restoreFocus } = move;
    const ticketTransition = fields.item_type === 'ticket' && fields.from_status !== fields.status;
    kanbanMoveBusy = true;
    setKanbanMoveFeedback('Salvando posição…');
    try {
        if (ticketTransition && !statusConfirmed) {
            const update = await dashglpiAttendanceQuickUpdate(Number(fields.item_id), {
                action: 'update_status',
                status: fields.status,
            }, fields.from_status);
            if (!update.ok) throw new Error(update.error || 'Não foi possível mover o chamado.');
            statusConfirmed = true;
        }
        const result = await dashglpiPostForm(`${PLUGIN_ROOT}/ajax/kanban_tasks.php`, fields, 'Erro de conexão ao salvar a posição.');
        if (!result?.ok) throw new Error(result?.error || 'Não foi possível salvar a posição.');
        await loadTicketLists();
        setKanbanMoveFeedback('Posição salva.');
        const card = document.querySelector(`#ticketsKanban [data-kanban-key="${key}"]`);
        if (card?.getClientRects().length) {
            card.scrollIntoView({ block: 'nearest', inline: 'nearest' });
            if (restoreFocus && !document.querySelector('#ticketDetailModal.active')) {
                card.querySelector('[data-kanban-move]')?.focus({ preventScroll: true });
            }
        }
        return true;
    } catch (error) {
        await loadTicketLists();
        if (ticketTransition && statusConfirmed) {
            setKanbanMoveFeedback(`O status foi alterado no GLPI. ${error.message}`, true, move);
        } else {
            setKanbanMoveFeedback(error.message, true);
        }
        return false;
    } finally {
        kanbanMoveBusy = false;
        renderKanbanMoveFeedback();
    }
}

document.addEventListener('DOMContentLoaded', initKanbanTaskModal);

async function takeKanbanTicket(ticketId) {
    const userId = (typeof DASHGLPI_CURRENT_USER_ID !== 'undefined') ? DASHGLPI_CURRENT_USER_ID : 0;
    if (!userId) { alert('Usuário não identificado.'); return; }
    await assignKanbanTicket(ticketId, userId, true);
}

async function assignKanbanTicket(ticketId, userId, take = false) {
    try {
        const data = await dashglpiAttendanceQuickUpdate(ticketId, {
            action: take ? 'take' : 'assign',
            user_id: userId,
        });
        if (data.ok) {
            await loadTicketLists();
        } else {
            // Mesmo tratamento de card obsoleto do updateTicketKanbanStatus (mesmo endpoint/risco).
            await loadTicketLists();
            alert('Erro ao atribuir técnico: ' + (data.error || 'Desconhecido') + '\nA lista foi atualizada.');
        }
    } catch {
        alert('Erro de conexão ao atribuir técnico.');
    }
}

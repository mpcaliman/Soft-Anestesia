'use strict';

/* Modal genérico de apresentação. Mantém o contrato global `modal` usado
   pelos handlers legados e não decide autorização, persistência ou clínica. */
const modal = {
  /* JANELA QUE NÃO PODE SUMIR CALADA. Algumas janelas pedem uma resposta que
     não pode se perder — a da cobrança ao finalizar é a principal: fechada
     por um clique fora, um Esc ou outra janela abrindo por cima, o atendimento
     ficava finalizado SEM lançamento e sem ninguém saber. Quem abre uma janela
     assim registra uma guarda:
       aoDispensar  — clique fora / Esc: em vez de fechar, a guarda decide;
       aoSubstituir — outra janela vai ocupar o lugar: a guarda é avisada antes
                      (para reabrir depois, quando o lugar vagar).
     Fechar pelos botões da própria janela (modal.close) desarma a guarda. */
  _guarda: null,
  proteger(guarda) { modal._guarda = guarda || null; },
  open(title, bodyHTML, footerHTML = '') {
    const anterior = modal._guarda;
    modal._guarda = null;
    if (anterior && typeof anterior.aoSubstituir === 'function') { try { anterior.aoSubstituir(); } catch (e) {} }
    try { window.dispatchEvent(new Event('soft:modal-open')); } catch (e) {}
    document.getElementById('modal-title').textContent = title;
    document.getElementById('modal-body').innerHTML = bodyHTML;
    document.getElementById('modal-footer').innerHTML = footerHTML;
    document.getElementById('modal-backdrop').classList.add('show');
    modal._soltarPosicao();
    /* toda janela se arrasta pelo cabeçalho e muda de tamanho pelo canto */
    modal._sujo = false; modal._confirmarSempre = false;
    modal.arrastavel();
    modal._vigiarEdicao();
    /* esconde FABs/barras flutuantes enquanto o modal está aberto */
    document.body.classList.add('tem-modal');
  },
  /* JANELA ARRASTÁVEL (pedido dele, 03/12 — a do financeiro): arrasta pelo
     cabeçalho para conferir o que está atrás antes de decidir. Volta ao
     centro na próxima janela. */
  _soltarPosicao() {
    const box = document.getElementById('modal'); if (!box) return;
    box.style.transform = ''; box.style.width = ''; box.style.height = '';
    box.classList.remove('modal-arrastavel');
  },
  /* FECHAR SEM QUERER NÃO PODE APAGAR O TRABALHO. Um clique fora da janela
     fechava tudo — e a conciliação marcada, os campos preenchidos, iam junto.
     Agora, se algo foi digitado ou marcado (ou a janela é de trabalho, como a
     revisão do extrato), o clique fora / Esc pergunta antes. Os botões da
     própria janela (Cancelar, Aplicar, Fechar) continuam fechando direto. */
  _sujo: false, _confirmarSempre: false,
  confirmarAoFechar() { modal._confirmarSempre = true; },
  _vigiarEdicao() {
    const body = document.getElementById('modal-body');
    if (!body || body._vigiaSujo || typeof body.addEventListener !== 'function') return;
    body._vigiaSujo = true;
    const marcar = () => { modal._sujo = true; };
    body.addEventListener('input', marcar);
    body.addEventListener('change', marcar);
  },
  arrastavel() {
    const box = document.getElementById('modal');
    const cab = box && box.querySelector('.modal-header');
    if (!box || !cab) return;
    box.classList.add('modal-arrastavel');
    if (cab._arrastoLigado) return;
    cab._arrastoLigado = true;
    let ini = null;
    cab.addEventListener('pointerdown', ev => {
      if (!box.classList.contains('modal-arrastavel') || (ev.target.closest && ev.target.closest('button'))) return;
      const m = /translate\((-?[\d.]+)px,\s*(-?[\d.]+)px\)/.exec(box.style.transform || '');
      ini = { x: ev.clientX, y: ev.clientY, dx: m ? +m[1] : 0, dy: m ? +m[2] : 0 };
      try { cab.setPointerCapture(ev.pointerId); } catch (e) {}
    });
    cab.addEventListener('pointermove', ev => {
      if (!ini) return;
      /* não sai da tela: a do financeiro não pode ser dispensada, e perdida
         fora da vista prenderia a pessoa */
      const lx = Math.max(160, window.innerWidth / 2 - 60), ly = Math.max(120, window.innerHeight / 2 - 60);
      const x = Math.max(-lx, Math.min(lx, ini.dx + ev.clientX - ini.x)), y = Math.max(-ly, Math.min(ly, ini.dy + ev.clientY - ini.y));
      box.style.transform = 'translate(' + x + 'px, ' + y + 'px)';
    });
    const soltar = () => { ini = null; };
    cab.addEventListener('pointerup', soltar); cab.addEventListener('pointercancel', soltar);
  },
  close() {
    modal._guarda = null;
    modal._soltarPosicao();
    try { window.dispatchEvent(new Event('soft:modal-close')); } catch (e) {}
    document.getElementById('modal-backdrop').classList.remove('show');
    document.body.classList.remove('tem-modal');
  },
  /* clique fora / Esc */
  dispensar() {
    const g = modal._guarda;
    if (g && typeof g.aoDispensar === 'function') { try { g.aoDispensar(); } catch (e) {} return; }
    if ((modal._sujo || modal._confirmarSempre) &&
        !window.confirm('Fechar a janela?\n\nO que foi marcado ou digitado aqui ainda não foi aplicado e será perdido.')) return;
    modal.close();
  }
};

/* Fechar com clique fora. */
document.addEventListener('click', e => {
  const bd = document.getElementById('modal-backdrop');
  if (bd && e.target === bd) modal.dispensar();
});

document.addEventListener('keydown', e => {
  if (e.key !== 'Escape') return;
  /* Os quadros de detalhe da ficha (bloqueio, via aérea, acessos) não são o
     modal comum — os campos precisam continuar dentro do formulário —, mas
     fecham pelo mesmo Esc. */
  try {
    if (document.querySelector('.bloq-janela')) {
      anestesia.tecnicaDet.fecharJanela();
      return;
    }
  } catch (er) {}
  if (!document.getElementById('modal-backdrop')?.classList.contains('show')) return;
  modal.dispensar();
});

/* FIM DO MODAL DE APRESENTAÇÃO */

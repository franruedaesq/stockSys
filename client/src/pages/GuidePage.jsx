import React, { useEffect, useMemo, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  BarChart3,
  BookOpen,
  ChevronLeft,
  ChevronRight,
  ExternalLink,
  HelpCircle,
  Lightbulb,
  Package,
  Printer,
  Search,
  Settings,
  ShoppingBag,
  Wallet,
  X,
  ZoomIn
} from 'lucide-react';
import { useAuth } from '../context/AuthContext.jsx';
import { GUIDE_MODULES, KEYBOARD_SHORTCUTS } from '../data/guideSections.js';
import { Modal } from '../components/ui.jsx';

const ICONS = {
  ShoppingBag,
  Package,
  Wallet,
  BookOpen,
  BarChart3,
  Printer,
  Settings
};

function screenButtonLabel(screenId, settingsTab) {
  if (screenId === 'pos') return 'Mostrador';
  if (screenId === 'stock') return 'Stock';
  if (screenId === 'cash') return 'Caja';
  if (screenId === 'catalog') return 'Catálogo';
  if (screenId === 'reports') return 'Reportes';
  if (screenId === 'settings') {
    if (settingsTab === 'modules') return 'Config → Funciones';
    if (settingsTab === 'printer') return 'Config → Impresora';
    if (settingsTab === 'shop') return 'Config → Local y Ticket';
    if (settingsTab === 'system') return 'Config → Sistema';
    if (settingsTab === 'users') return 'Config → Usuarios';
    return 'Config → Mostrador';
  }
  return 'Pantalla';
}

export default function GuidePage({ onNavigate }) {
  const { user } = useAuth();
  const isOwner = user?.role === 'owner';

  const [selectedPageId, setSelectedPageId] = useState(null);
  const [search, setSearch] = useState('');
  const [lightbox, setLightbox] = useState(null); // { shots, index }

  // Strict role filtering: Employee ONLY sees employee modules; Owner sees ALL
  const allowedModules = useMemo(
    () => GUIDE_MODULES.filter((m) => (isOwner ? true : m.audience === 'all')),
    [isOwner]
  );

  const flatPages = useMemo(() => {
    const out = [];
    for (const mod of allowedModules) {
      for (const page of mod.pages) {
        out.push({ ...page, moduleId: mod.id, moduleTitle: mod.title, moduleAudience: mod.audience });
      }
    }
    return out;
  }, [allowedModules]);

  const currentIdx = useMemo(
    () => (selectedPageId ? flatPages.findIndex((p) => p.id === selectedPageId) : -1),
    [flatPages, selectedPageId]
  );
  const currentPage = currentIdx >= 0 ? flatPages[currentIdx] : null;
  const prevPage = currentIdx > 0 ? flatPages[currentIdx - 1] : null;
  const nextPage = currentIdx >= 0 && currentIdx < flatPages.length - 1 ? flatPages[currentIdx + 1] : null;

  // Instant search across allowed pages only
  const searchResults = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return [];
    return flatPages.filter((p) => {
      const hay = [
        p.moduleTitle,
        p.screenLabel,
        p.title,
        p.summary,
        ...(p.options || []).map((o) => `${o.title} ${o.desc}`),
        ...(p.tips || []),
        ...(p.screenshots || []).map((s) => s.caption)
      ].join(' ').toLowerCase();
      return hay.includes(q);
    });
  }, [flatPages, search]);

  // Lightbox keyboard navigation
  useEffect(() => {
    if (!lightbox) return;
    const onKey = (e) => {
      if (e.key === 'ArrowRight' && lightbox.shots.length > 1) {
        setLightbox((lb) => ({ ...lb, index: (lb.index + 1) % lb.shots.length }));
      } else if (e.key === 'ArrowLeft' && lightbox.shots.length > 1) {
        setLightbox((lb) => ({ ...lb, index: (lb.index - 1 + lb.shots.length) % lb.shots.length }));
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [lightbox]);

  // Ensure selected page remains valid if user changes
  useEffect(() => {
    if (selectedPageId && !flatPages.some((p) => p.id === selectedPageId)) {
      setSelectedPageId(null);
    }
  }, [selectedPageId, flatPages]);

  function openPage(pageId) {
    setSelectedPageId(pageId);
    setSearch('');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  function goToScreen(page) {
    if (!page) return;
    if (page.screenId === 'settings') {
      onNavigate('settings', page.settingsTab || 'pos');
    } else {
      onNavigate(page.screenId);
    }
  }

  const canJumpTo = (page) => {
    if (isOwner) return true;
    return ['pos', 'stock', 'cash'].includes(page.screenId);
  };

  const isSearching = Boolean(search.trim());

  return (
    <div className="space-y-4">
      {/* Top bare header */}
      <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
        <div className="flex items-baseline gap-2.5">
          <h1 className="font-semibold text-xl text-[#1C1917] flex items-center gap-2">
            <HelpCircle className="w-5 h-5 text-[#D95D39]" />
            Guía de StockSys
          </h1>
          <span className="text-xs text-[#78716C]">
            {isOwner ? `${allowedModules.length} secciones · Vista Dueño (completa)` : `${allowedModules.length} secciones · Vista Empleado`}
          </span>
        </div>

        <div className="relative w-full sm:w-72">
          <Search className="w-3.5 h-3.5 text-[#A8A29E] absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Buscar (ej: remito, IA, arqueo, impresora...)"
            className="w-full h-9 pl-8 pr-8 rounded-xl border border-[#D6CFC5] bg-white text-xs focus:outline-none focus:border-[#D95D39]"
          />
          {search && (
            <button
              type="button"
              onClick={() => setSearch('')}
              className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[#A8A29E] hover:text-[#1C1917] cursor-pointer"
              aria-label="Limpiar búsqueda"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      </div>

      {/* Main 2-column navigable layout */}
      <div className="grid grid-cols-1 lg:grid-cols-[260px_minmax(0,1fr)] gap-4 items-start">
        {/* Left Navigation Tree (sticky on desktop) */}
        <aside className="bg-white border border-[#E4DDD3] rounded-2xl p-3 shadow-xs lg:sticky lg:top-[66px] lg:max-h-[calc(100vh-84px)] lg:overflow-y-auto space-y-2.5">
          <button
            type="button"
            onClick={() => openPage(null)}
            className={`w-full text-left px-2.5 py-2 rounded-xl text-xs font-semibold transition cursor-pointer ${
              !currentPage && !isSearching
                ? 'bg-[#292524] text-white'
                : 'text-[#44403C] hover:bg-[#F5F2EC]'
            }`}
          >
            Inicio de la guía
          </button>

          <div className="space-y-2.5">
            {allowedModules.map((mod) => {
              const Icon = ICONS[mod.iconName] || HelpCircle;
              return (
                <div key={mod.id} className="space-y-0.5">
                  <div className="flex items-center justify-between gap-1.5 px-2 pt-1 text-xs font-semibold text-[#1C1917]">
                    <span className="flex items-center gap-1.5 truncate">
                      <Icon className="w-3.5 h-3.5 text-[#D95D39] shrink-0" />
                      <span className="truncate">{mod.title}</span>
                    </span>
                    {mod.audience === 'owner' && (
                      <span className="text-[10px] font-medium px-1.5 py-0.5 rounded bg-[#EFEAE2] text-[#57534E] shrink-0">
                        Dueño
                      </span>
                    )}
                  </div>
                  <div className="pl-2 space-y-0.5">
                    {mod.pages.map((p) => {
                      const active = currentPage?.id === p.id && !isSearching;
                      return (
                        <button
                          key={p.id}
                          type="button"
                          onClick={() => openPage(p.id)}
                          className={`w-full text-left px-2.5 py-1.5 rounded-lg text-xs transition cursor-pointer ${
                            active
                              ? 'bg-[#FFF3EC] text-[#B84323] font-semibold border border-[#F3D7CA]'
                              : 'text-[#57534E] hover:bg-[#FAF8F5] hover:text-[#1C1917]'
                          }`}
                        >
                          {p.title}
                        </button>
                      );
                    })}
                  </div>
                </div>
              );
            })}
          </div>
        </aside>

        {/* Right Reading Pane */}
        <section className="min-w-0 space-y-4">
          {isSearching ? (
            <div className="space-y-3">
              <div className="text-xs text-[#78716C]">
                {searchResults.length === 0
                  ? `No encontramos resultados para "${search}".`
                  : `${searchResults.length} ${searchResults.length === 1 ? 'resultado' : 'resultados'} para "${search}"`}
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                {searchResults.map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => openPage(p.id)}
                    className="text-left bg-white border border-[#E4DDD3] hover:border-[#D95D39] rounded-2xl p-4 shadow-xs space-y-1.5 transition cursor-pointer"
                  >
                    <div className="flex items-center justify-between gap-2 text-[11px] text-[#78716C]">
                      <span className="truncate">{p.screenLabel}</span>
                      {p.moduleAudience === 'owner' && (
                        <span className="px-1.5 py-0.5 rounded bg-[#EFEAE2] text-[#57534E] shrink-0">Solo Dueño</span>
                      )}
                    </div>
                    <div className="font-semibold text-sm text-[#1C1917]">{p.title}</div>
                    <p className="text-xs text-[#57534E] line-clamp-2">{p.summary}</p>
                  </button>
                ))}
              </div>
            </div>
          ) : !currentPage ? (
            /* HOME / INDEX VIEW */
            <div className="space-y-4">
              {/* Keyboard Shortcuts Cheat-sheet */}
              <div className="bg-white border border-[#E4DDD3] rounded-2xl p-4 shadow-xs space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <h2 className="font-semibold text-sm text-[#1C1917]">Atajos rápidos</h2>
                  <span className="text-xs text-[#78716C]">Machete para tener al lado de la PC</span>
                </div>
                <div className="flex flex-wrap gap-2">
                  {KEYBOARD_SHORTCUTS.map((s) => (
                    <div
                      key={s.keys}
                      className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl bg-[#FAF8F5] border border-[#EFEAE2] text-xs"
                    >
                      <kbd className="px-1.5 py-0.5 rounded bg-white border border-[#D6CFC5] font-mono font-semibold text-[#1C1917]">
                        {s.keys}
                      </kbd>
                      <span className="text-[#57534E]">{s.label}</span>
                    </div>
                  ))}
                </div>
              </div>

              {/* Module Cards Grid */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                {allowedModules.map((mod) => {
                  const Icon = ICONS[mod.iconName] || HelpCircle;
                  return (
                    <div
                      key={mod.id}
                      className="bg-white border border-[#E4DDD3] rounded-2xl p-4 shadow-xs flex flex-col gap-3"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="flex items-start gap-2.5 min-w-0">
                          <div className="w-9 h-9 rounded-xl bg-[#FFF3EC] text-[#D95D39] flex items-center justify-center shrink-0">
                            <Icon className="w-4 h-4" />
                          </div>
                          <div className="min-w-0">
                            <div className="flex items-center gap-2">
                              <h2 className="font-semibold text-sm text-[#1C1917]">{mod.title}</h2>
                              {mod.audience === 'owner' && (
                                <span className="text-[10px] font-medium px-1.5 py-0.5 rounded bg-[#EFEAE2] text-[#57534E]">
                                  Solo Dueño
                                </span>
                              )}
                            </div>
                            <p className="text-xs text-[#78716C] mt-0.5">{mod.shortDesc}</p>
                          </div>
                        </div>
                      </div>

                      <div className="divide-y divide-[#F0EBE3] border-t border-[#F0EBE3] pt-1">
                        {mod.pages.map((p) => (
                          <button
                            key={p.id}
                            type="button"
                            onClick={() => openPage(p.id)}
                            className="w-full py-2 flex items-center justify-between gap-2 text-left text-xs text-[#44403C] hover:text-[#B84323] transition cursor-pointer group"
                          >
                            <span className="font-medium truncate">{p.title}</span>
                            <ChevronRight className="w-3.5 h-3.5 text-[#A8A29E] group-hover:text-[#D95D39] shrink-0" />
                          </button>
                        ))}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          ) : (
            /* FOCUSED SUBPAGE VIEW */
            <div className="space-y-4">
              <div className="bg-white border border-[#E4DDD3] rounded-2xl p-5 shadow-xs space-y-4">
                {/* Breadcrumb + deep link */}
                <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-[#EFEAE2]">
                  <div className="flex flex-wrap items-center gap-1.5 text-xs text-[#78716C]">
                    <button
                      type="button"
                      onClick={() => openPage(null)}
                      className="hover:text-[#1C1917] cursor-pointer"
                    >
                      Inicio
                    </button>
                    <span>›</span>
                    <span>{currentPage.moduleTitle}</span>
                    <span>›</span>
                    <span className="text-[#1C1917] font-medium">{currentPage.screenLabel}</span>
                    {currentPage.moduleAudience === 'owner' && (
                      <span className="ml-1 text-[10px] font-medium px-1.5 py-0.5 rounded bg-[#EFEAE2] text-[#57534E]">
                        Solo Dueño
                      </span>
                    )}
                  </div>

                  {canJumpTo(currentPage) && (
                    <button
                      type="button"
                      onClick={() => goToScreen(currentPage)}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#D95D39] hover:bg-[#C24D2B] text-white text-xs font-medium cursor-pointer shrink-0"
                    >
                      Ir a {screenButtonLabel(currentPage.screenId, currentPage.settingsTab)}
                      <ExternalLink className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>

                {/* Title & What it does */}
                <div className="space-y-1.5">
                  <h2 className="font-semibold text-lg text-[#1C1917]">{currentPage.title}</h2>
                  <p className="text-sm text-[#57534E] leading-relaxed">{currentPage.summary}</p>
                </div>

                {/* Screenshots showcase */}
                {currentPage.screenshots?.length > 0 && (
                  <div className={`grid gap-3 ${
                    currentPage.screenshots.length >= 2 ? 'grid-cols-1 md:grid-cols-2' : 'grid-cols-1'
                  }`}>
                    {currentPage.screenshots.map((shot, idx) => (
                      <figure
                        key={shot.src}
                        className={`rounded-xl border border-[#E4DDD3] bg-[#FAF8F5] overflow-hidden flex flex-col ${
                          currentPage.screenshots.length === 3 && idx === 2 ? 'md:col-span-2' : ''
                        }`}
                      >
                        <button
                          type="button"
                          onClick={() => setLightbox({ shots: currentPage.screenshots, index: idx })}
                          className="relative group block w-full overflow-hidden bg-[#EFEAE2] cursor-zoom-in"
                        >
                          <img
                            src={shot.src}
                            alt={shot.caption}
                            loading="lazy"
                            className="w-full h-auto object-cover transition-transform duration-200 group-hover:scale-[1.015]"
                          />
                          <span className="opacity-0 group-hover:opacity-100 transition absolute right-2 bottom-2 inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-[#1C1917]/80 text-white text-xs">
                            <ZoomIn className="w-3.5 h-3.5" /> Ampliar
                          </span>
                        </button>
                        <figcaption className="px-3 py-2 text-xs text-[#57534E] border-t border-[#EFEAE2]">
                          {shot.caption}
                        </figcaption>
                      </figure>
                    ))}
                  </div>
                )}

                {/* Possibilities & Options */}
                {currentPage.options?.length > 0 && (
                  <div className="space-y-2.5 pt-1">
                    <h3 className="font-semibold text-sm text-[#1C1917]">Posibilidades y modos disponibles</h3>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                      {currentPage.options.map((opt) => (
                        <div
                          key={opt.title}
                          className="rounded-xl p-3 bg-[#FAF8F5] border border-[#EFEAE2] space-y-1"
                        >
                          <div className="font-semibold text-xs text-[#1C1917]">{opt.title}</div>
                          <p className="text-xs text-[#57534E] leading-relaxed">{opt.desc}</p>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {/* Quick Tips */}
                {currentPage.tips?.length > 0 && (
                  <div className="rounded-xl p-3.5 bg-[#FFFBEB] border border-[#FDE68A] space-y-1.5">
                    <div className="flex items-center gap-1.5 text-xs font-semibold text-[#92400E]">
                      <Lightbulb className="w-3.5 h-3.5" /> Consejos rápidos
                    </div>
                    <ul className="space-y-1 text-xs text-[#78350F] list-disc pl-4">
                      {currentPage.tips.map((tip) => (
                        <li key={tip}>{tip}</li>
                      ))}
                    </ul>
                  </div>
                )}
              </div>

              {/* Prev / Next navigation */}
              <div className="flex items-center justify-between gap-2 text-xs">
                {prevPage ? (
                  <button
                    type="button"
                    onClick={() => openPage(prevPage.id)}
                    className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-white border border-[#E4DDD3] hover:border-[#292524] font-medium text-[#44403C] cursor-pointer"
                  >
                    <ArrowLeft className="w-3.5 h-3.5" />
                    <span className="truncate max-w-[180px] sm:max-w-none">{prevPage.title}</span>
                  </button>
                ) : <div />}

                {nextPage && (
                  <button
                    type="button"
                    onClick={() => openPage(nextPage.id)}
                    className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-[#292524] hover:bg-[#1C1917] text-white font-medium cursor-pointer"
                  >
                    <span className="truncate max-w-[180px] sm:max-w-none">{nextPage.title}</span>
                    <ArrowRight className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
            </div>
          )}
        </section>
      </div>

      {/* Lightbox Modal */}
      <Modal
        open={Boolean(lightbox)}
        onClose={() => setLightbox(null)}
        title={lightbox ? lightbox.shots[lightbox.index]?.caption : ''}
        maxWidth="max-w-5xl"
      >
        {lightbox && (
          <div className="space-y-3">
            <div className="relative bg-[#FAF8F5] rounded-xl border border-[#EFEAE2] overflow-hidden">
              <img
                src={lightbox.shots[lightbox.index].src}
                alt={lightbox.shots[lightbox.index].caption}
                className="w-full h-auto block"
              />
            </div>
            {lightbox.shots.length > 1 && (
              <div className="flex items-center justify-between text-xs text-[#57534E]">
                <button
                  type="button"
                  onClick={() => setLightbox((lb) => ({ ...lb, index: (lb.index - 1 + lb.shots.length) % lb.shots.length }))}
                  className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border border-[#E4DDD3] bg-white hover:border-[#292524] cursor-pointer"
                >
                  <ChevronLeft className="w-3.5 h-3.5" /> Anterior
                </button>
                <span className="tabular-nums font-medium">
                  {lightbox.index + 1} / {lightbox.shots.length}
                </span>
                <button
                  type="button"
                  onClick={() => setLightbox((lb) => ({ ...lb, index: (lb.index + 1) % lb.shots.length }))}
                  className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border border-[#E4DDD3] bg-white hover:border-[#292524] cursor-pointer"
                >
                  Siguiente <ChevronRight className="w-3.5 h-3.5" />
                </button>
              </div>
            )}
          </div>
        )}
      </Modal>
    </div>
  );
}

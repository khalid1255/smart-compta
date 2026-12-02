import { useCallback, useEffect, useState, type FormEvent } from 'react';
import {
  Archive,
  Edit3,
  FolderPlus,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import { apiRequest, ApiError } from '../services/api';
import { formatMad, formatPricingMode } from '../utils/format';

type PricingMode = 'FIXED' | 'VARIABLE' | 'MANUAL' | 'ON_REQUEST';

interface ServiceCategory {
  id: number;
  code: string;
  name: string;
  description: string | null;
  sortOrder: number;
  isActive: boolean;
  servicesCount: number;
  activeServicesCount: number;
}

interface ServiceItem {
  id: number;
  categoryId: number | null;
  categoryName: string | null;
  name: string;
  description: string | null;
  pricingMode: PricingMode;
  defaultPrice: number | null;
  unitLabel: string;
  isActive: boolean;
  isArchived: boolean;
  sortOrder: number;
}

const PRICING_OPTIONS: Array<{ value: PricingMode; label: string }> = [
  { value: 'FIXED', label: 'Prix fixe' },
  { value: 'VARIABLE', label: 'Prix variable' },
  { value: 'ON_REQUEST', label: 'Prix sur demande' },
  { value: 'MANUAL', label: 'Prix personnalisé par devis' },
];

export function CataloguePage() {
  const [activeTab, setActiveTab] = useState<'services' | 'categories'>(
    'services'
  );
  const [categories, setCategories] = useState<ServiceCategory[]>([]);
  const [services, setServices] = useState<ServiceItem[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);

  const [loading, setLoading] = useState(true);
  const [notice, setNotice] = useState<{
    type: 'success' | 'error';
    text: string;
  } | null>(null);

  // Filters
  const [search, setSearch] = useState('');
  const [filterCategoryId, setFilterCategoryId] = useState<string>('ALL');
  const [filterPricing, setFilterPricing] = useState<string>('ALL');
  const [filterStatus, setFilterStatus] = useState<
    'ALL' | 'ACTIVE' | 'INACTIVE' | 'ARCHIVED'
  >('ALL');

  // Service modal
  const [serviceModalOpen, setServiceModalOpen] = useState(false);
  const [editingService, setEditingService] = useState<ServiceItem | null>(
    null
  );
  const [svcCategoryId, setSvcCategoryId] = useState<string>('');
  const [svcName, setSvcName] = useState('');
  const [svcDescription, setSvcDescription] = useState('');
  const [svcPricingMode, setSvcPricingMode] = useState<PricingMode>('MANUAL');
  const [svcDefaultPrice, setSvcDefaultPrice] = useState('');
  const [svcUnitLabel, setSvcUnitLabel] = useState('Forfait');
  const [svcIsActive, setSvcIsActive] = useState(true);
  const [savingService, setSavingService] = useState(false);

  // Category modal
  const [catModalOpen, setCatModalOpen] = useState(false);
  const [editingCat, setEditingCat] = useState<ServiceCategory | null>(null);
  const [catName, setCatName] = useState('');
  const [catDescription, setCatDescription] = useState('');
  const [catSortOrder, setCatSortOrder] = useState('1');
  const [catIsActive, setCatIsActive] = useState(true);
  const [savingCat, setSavingCat] = useState(false);

  // Delete confirmation
  const [confirmDelete, setConfirmDelete] = useState<
    | { type: 'service'; id: number; name: string }
    | { type: 'category'; id: number; name: string }
    | null
  >(null);
  const [deleting, setDeleting] = useState(false);

  const loadCategories = useCallback(async () => {
    const res = await apiRequest<{ categories: ServiceCategory[] }>(
      '/api/admin/catalog/categories?includeInactive=true'
    );
    setCategories(res.categories);
    return res.categories;
  }, []);

  const loadServices = useCallback(async () => {
    setLoading(true);
    try {
      const qs = new URLSearchParams({
        page: String(page),
        pageSize: '20',
        status: filterStatus,
      });
      if (filterCategoryId !== 'ALL') qs.set('categoryId', filterCategoryId);
      if (filterPricing !== 'ALL') qs.set('pricingMode', filterPricing);
      if (search.trim()) qs.set('search', search.trim());

      const res = await apiRequest<{
        items: ServiceItem[];
        total: number;
        totalPages: number;
      }>(`/api/admin/catalog/services?${qs.toString()}`);

      setServices(res.items);
      setTotal(res.total);
      setTotalPages(res.totalPages);
    } catch (err) {
      setNotice({
        type: 'error',
        text:
          err instanceof ApiError
            ? err.message
            : 'Impossible de charger le catalogue des prestations.',
      });
    } finally {
      setLoading(false);
    }
  }, [page, filterStatus, filterCategoryId, filterPricing, search]);

  useEffect(() => {
    void loadCategories().catch(() => {});
  }, [loadCategories]);

  useEffect(() => {
    void loadServices();
  }, [loadServices]);

  const openCreateService = () => {
    setEditingService(null);
    setSvcCategoryId(
      filterCategoryId !== 'ALL'
        ? filterCategoryId
        : categories[0]
          ? String(categories[0].id)
          : ''
    );
    setSvcName('');
    setSvcDescription('');
    setSvcPricingMode('MANUAL');
    setSvcDefaultPrice('');
    setSvcUnitLabel('Forfait');
    setSvcIsActive(true);
    setServiceModalOpen(true);
  };

  const openEditService = (svc: ServiceItem) => {
    setEditingService(svc);
    setSvcCategoryId(
      svc.categoryId
        ? String(svc.categoryId)
        : categories[0]
          ? String(categories[0].id)
          : ''
    );
    setSvcName(svc.name);
    setSvcDescription(svc.description || '');
    setSvcPricingMode(svc.pricingMode);
    setSvcDefaultPrice(
      svc.defaultPrice !== null && svc.defaultPrice !== undefined
        ? String(svc.defaultPrice)
        : ''
    );
    setSvcUnitLabel(svc.unitLabel || 'Forfait');
    setSvcIsActive(svc.isActive);
    setServiceModalOpen(true);
  };

  const handleSaveService = async (e: FormEvent) => {
    e.preventDefault();
    setSavingService(true);
    setNotice(null);

    const parsedPrice =
      svcDefaultPrice.trim() === '' ? null : Number(svcDefaultPrice);

    try {
      const payload = {
        categoryId: Number(svcCategoryId),
        name: svcName.trim(),
        description: svcDescription.trim() || null,
        pricingMode: svcPricingMode,
        defaultPrice: parsedPrice,
        unitLabel: svcUnitLabel.trim() || 'Forfait',
        isActive: svcIsActive,
      };

      if (editingService) {
        await apiRequest(`/api/admin/catalog/services/${editingService.id}`, {
          method: 'PUT',
          body: JSON.stringify(payload),
        });
        setNotice({
          type: 'success',
          text: 'Prestation mise à jour avec succès.',
        });
      } else {
        await apiRequest('/api/admin/catalog/services', {
          method: 'POST',
          body: JSON.stringify(payload),
        });
        setNotice({
          type: 'success',
          text: 'Prestation ajoutée au catalogue.',
        });
      }

      setServiceModalOpen(false);
      await Promise.all([loadCategories(), loadServices()]);
    } catch (err) {
      setNotice({
        type: 'error',
        text:
          err instanceof ApiError
            ? err.message
            : 'Erreur lors de l’enregistrement de la prestation.',
      });
    } finally {
      setSavingService(false);
    }
  };

  const handleArchiveToggle = async (svc: ServiceItem) => {
    setNotice(null);
    try {
      await apiRequest(
        `/api/admin/catalog/services/${svc.id}/${svc.isArchived ? 'restore' : 'archive'}`,
        { method: 'POST', body: JSON.stringify({}) }
      );
      setNotice({
        type: 'success',
        text: svc.isArchived
          ? 'Prestation restaurée dans le catalogue actif.'
          : 'Prestation archivée (les devis historiques restent inchangés).',
      });
      await Promise.all([loadCategories(), loadServices()]);
    } catch (err) {
      setNotice({
        type: 'error',
        text:
          err instanceof ApiError
            ? err.message
            : 'Impossible de modifier le statut d’archivage.',
      });
    }
  };

  const openCreateCategory = () => {
    setEditingCat(null);
    setCatName('');
    setCatDescription('');
    setCatSortOrder(String(categories.length + 1));
    setCatIsActive(true);
    setCatModalOpen(true);
  };

  const openEditCategory = (cat: ServiceCategory) => {
    setEditingCat(cat);
    setCatName(cat.name);
    setCatDescription(cat.description || '');
    setCatSortOrder(String(cat.sortOrder));
    setCatIsActive(cat.isActive);
    setCatModalOpen(true);
  };

  const handleSaveCategory = async (e: FormEvent) => {
    e.preventDefault();
    setSavingCat(true);
    setNotice(null);
    try {
      const payload = {
        name: catName.trim(),
        description: catDescription.trim() || null,
        sortOrder: Number(catSortOrder) || 0,
        isActive: catIsActive,
      };
      if (editingCat) {
        await apiRequest(`/api/admin/catalog/categories/${editingCat.id}`, {
          method: 'PUT',
          body: JSON.stringify(payload),
        });
        setNotice({
          type: 'success',
          text: 'Catégorie mise à jour.',
        });
      } else {
        await apiRequest('/api/admin/catalog/categories', {
          method: 'POST',
          body: JSON.stringify(payload),
        });
        setNotice({
          type: 'success',
          text: 'Nouvelle catégorie créée.',
        });
      }
      setCatModalOpen(false);
      await Promise.all([loadCategories(), loadServices()]);
    } catch (err) {
      setNotice({
        type: 'error',
        text:
          err instanceof ApiError
            ? err.message
            : 'Erreur lors de la sauvegarde de la catégorie.',
      });
    } finally {
      setSavingCat(false);
    }
  };

  const handleConfirmDelete = async () => {
    if (!confirmDelete) return;
    setDeleting(true);
    setNotice(null);
    try {
      if (confirmDelete.type === 'service') {
        await apiRequest(`/api/admin/catalog/services/${confirmDelete.id}`, {
          method: 'DELETE',
          body: JSON.stringify({}),
        });
        setNotice({ type: 'success', text: 'Prestation supprimée.' });
      } else {
        await apiRequest(`/api/admin/catalog/categories/${confirmDelete.id}`, {
          method: 'DELETE',
          body: JSON.stringify({}),
        });
        setNotice({ type: 'success', text: 'Catégorie supprimée.' });
      }
      setConfirmDelete(null);
      await Promise.all([loadCategories(), loadServices()]);
    } catch (err) {
      setNotice({
        type: 'error',
        text:
          err instanceof ApiError
            ? err.message
            : 'Suppression impossible.',
      });
      setConfirmDelete(null);
    } finally {
      setDeleting(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Header & Tabs */}
      <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
        <div>
          <h2 className="text-lg font-semibold text-slate-900">
            Catalogue des prestations & Catégories
          </h2>
          <p className="text-xs text-slate-500 mt-0.5">
            Tarification libre administrée par le cabinet · Aucun tarif imposé
          </p>
        </div>

        <div className="flex flex-col sm:flex-row sm:items-center gap-2 w-full lg:w-auto min-w-0">
          <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-md overflow-x-auto no-scrollbar max-w-full">
            <button
              type="button"
              onClick={() => setActiveTab('services')}
              className={`px-3 py-1.5 min-h-[38px] sm:min-h-0 shrink-0 text-xs font-medium rounded transition-colors whitespace-nowrap ${
                activeTab === 'services'
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Catalogue des prestations
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('categories')}
              className={`px-3 py-1.5 min-h-[38px] sm:min-h-0 shrink-0 text-xs font-medium rounded transition-colors whitespace-nowrap ${
                activeTab === 'categories'
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Gestion des catégories
            </button>
          </div>

          {activeTab === 'services' ? (
            <button
              type="button"
              onClick={openCreateService}
              className="inline-flex items-center justify-center gap-1.5 px-4 py-2 min-h-[42px] sm:min-h-0 rounded-md text-xs font-medium text-white bg-navy-900 hover:bg-navy-800 whitespace-nowrap w-full sm:w-auto"
            >
              <Plus className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Ajouter une prestation</span>
            </button>
          ) : (
            <button
              type="button"
              onClick={openCreateCategory}
              className="inline-flex items-center justify-center gap-1.5 px-4 py-2 min-h-[42px] sm:min-h-0 rounded-md text-xs font-medium text-white bg-navy-900 hover:bg-navy-800 whitespace-nowrap w-full sm:w-auto"
            >
              <FolderPlus className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Nouvelle catégorie</span>
            </button>
          )}
        </div>
      </div>

      {notice && (
        <div
          className={`px-4 py-3 rounded-md border text-xs flex items-center justify-between gap-4 ${
            notice.type === 'success'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
              : 'bg-red-50 border-red-200 text-red-900'
          }`}
        >
          <span>{notice.text}</span>
          <button
            type="button"
            onClick={() => setNotice(null)}
            className="text-current opacity-70 hover:opacity-100"
            aria-label="Fermer la notification"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {activeTab === 'services' ? (
        <>
          {/* Filters */}
          <div className="bg-white border border-slate-200 rounded-lg p-4 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
            <div className="relative lg:col-span-2">
              <Search
                className="h-4 w-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2"
                aria-hidden="true"
              />
              <input
                type="search"
                value={search}
                onChange={(e) => {
                  setSearch(e.target.value);
                  setPage(1);
                }}
                placeholder="Rechercher une prestation ou catégorie..."
                aria-label="Rechercher une prestation"
                className="w-full pl-9 pr-3 py-2 text-xs border border-slate-200 rounded-md"
              />
            </div>

            <select
              value={filterCategoryId}
              onChange={(e) => {
                setFilterCategoryId(e.target.value);
                setPage(1);
              }}
              aria-label="Filtrer par catégorie"
              className="px-3 py-2 text-xs border border-slate-200 rounded-md bg-white text-slate-700"
            >
              <option value="ALL">Toutes catégories</option>
              {categories.map((c) => (
                <option key={c.id} value={String(c.id)}>
                  {c.name} ({c.servicesCount})
                </option>
              ))}
            </select>

            <select
              value={filterPricing}
              onChange={(e) => {
                setFilterPricing(e.target.value);
                setPage(1);
              }}
              aria-label="Filtrer par type de tarification"
              className="px-3 py-2 text-xs border border-slate-200 rounded-md bg-white text-slate-700"
            >
              <option value="ALL">Tous types de prix</option>
              {PRICING_OPTIONS.map((p) => (
                <option key={p.value} value={p.value}>
                  {p.label}
                </option>
              ))}
            </select>

            <select
              value={filterStatus}
              onChange={(e) => {
                setFilterStatus(
                  e.target.value as 'ALL' | 'ACTIVE' | 'INACTIVE' | 'ARCHIVED'
                );
                setPage(1);
              }}
              aria-label="Filtrer par statut"
              className="px-3 py-2 text-xs border border-slate-200 rounded-md bg-white text-slate-700"
            >
              <option value="ALL">Catalogue courant</option>
              <option value="ACTIVE">Actives uniquement</option>
              <option value="INACTIVE">Inactives uniquement</option>
              <option value="ARCHIVED">Archivées</option>
            </select>
          </div>

          {/* Services Table */}
          <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
            <div className="px-5 py-3 border-b border-slate-200 flex items-center justify-between text-xs text-slate-500">
              <span className="font-mono tabular-nums">
                {total} prestation{total > 1 ? 's' : ''}
              </span>
              <button
                type="button"
                onClick={loadServices}
                disabled={loading}
                className="inline-flex items-center gap-1.5 text-slate-600 hover:text-slate-900"
              >
                <RefreshCw
                  className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`}
                  aria-hidden="true"
                />
                <span>Actualiser</span>
              </button>
            </div>

            {loading && services.length === 0 ? (
              <div className="p-8 text-xs text-slate-500">
                Chargement du catalogue...
              </div>
            ) : services.length === 0 ? (
              <div className="p-10 text-center space-y-3">
                <p className="text-xs text-slate-500">
                  Aucune prestation ne correspond aux filtres sélectionnés.
                </p>
                <button
                  type="button"
                  onClick={openCreateService}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-md text-xs font-medium text-white bg-navy-900 hover:bg-navy-800"
                >
                  <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Ajouter une prestation</span>
                </button>
              </div>
            ) : (
              <>
                <div className="md:hidden divide-y divide-slate-100 text-xs">
                  {services.map((svc) => (
                    <div key={svc.id} className="p-4 space-y-2.5">
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <p className="font-semibold text-slate-900 break-words">
                            {svc.name}
                          </p>
                          <p className="text-[11px] text-slate-500 mt-0.5">
                            {svc.categoryName || 'Non classée'}
                          </p>
                        </div>
                        <div className="shrink-0">
                          {svc.isArchived ? (
                            <span className="text-slate-500 font-medium">
                              Archivée
                            </span>
                          ) : svc.isActive ? (
                            <span className="text-emerald-700 font-medium">
                              Active
                            </span>
                          ) : (
                            <span className="text-amber-700 font-medium">
                              Inactive
                            </span>
                          )}
                        </div>
                      </div>

                      {svc.description && (
                        <p className="text-slate-500 text-[11px] line-clamp-2">
                          {svc.description}
                        </p>
                      )}

                      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] bg-slate-50 border border-slate-100 rounded p-2.5">
                        <span className="text-slate-600">
                          {formatPricingMode(svc.pricingMode)} · {svc.unitLabel}
                        </span>
                        <span className="font-mono tabular-nums font-semibold text-slate-900">
                          {svc.defaultPrice !== null
                            ? formatMad(svc.defaultPrice)
                            : 'À définir par devis'}
                        </span>
                      </div>

                      <div className="flex flex-wrap items-center gap-2 pt-1">
                        <button
                          type="button"
                          onClick={() => openEditService(svc)}
                          className="inline-flex items-center justify-center gap-1 flex-1 px-2.5 py-2 min-h-[38px] rounded border border-slate-200 text-slate-700 hover:bg-slate-50"
                        >
                          <Edit3 className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>Modifier</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => handleArchiveToggle(svc)}
                          className="inline-flex items-center justify-center gap-1 flex-1 px-2.5 py-2 min-h-[38px] rounded border border-slate-200 text-slate-700 hover:bg-slate-50"
                        >
                          {svc.isArchived ? (
                            <>
                              <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                              <span>Restaurer</span>
                            </>
                          ) : (
                            <>
                              <Archive className="h-3.5 w-3.5" aria-hidden="true" />
                              <span>Archiver</span>
                            </>
                          )}
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            setConfirmDelete({
                              type: 'service',
                              id: svc.id,
                              name: svc.name,
                            })
                          }
                          aria-label={`Supprimer ${svc.name}`}
                          className="p-2 min-h-[38px] min-w-[38px] inline-flex items-center justify-center rounded border border-red-200 text-red-700 hover:bg-red-50"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>

                <div className="hidden md:block overflow-x-auto">
                  <table className="w-full text-left border-collapse">
                    <thead>
                      <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                        <th className="py-3 px-5">Prestation</th>
                        <th className="py-3 px-4">Catégorie</th>
                        <th className="py-3 px-4">Mode tarifaire</th>
                        <th className="py-3 px-4 text-right">Tarif indicatif HT</th>
                        <th className="py-3 px-4">Statut</th>
                        <th className="py-3 px-5 text-right">Actions</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 text-xs">
                      {services.map((svc) => (
                        <tr key={svc.id} className="hover:bg-slate-50/70">
                          <td className="py-3 px-5">
                            <p className="font-semibold text-slate-900">
                              {svc.name}
                            </p>
                            {svc.description && (
                              <p className="text-slate-500 mt-0.5 max-w-md truncate">
                                {svc.description}
                              </p>
                            )}
                          </td>
                          <td className="py-3 px-4 text-slate-700 whitespace-nowrap">
                            {svc.categoryName || 'Non classée'}
                          </td>
                          <td className="py-3 px-4 text-slate-700 whitespace-nowrap">
                            {formatPricingMode(svc.pricingMode)} · {svc.unitLabel}
                          </td>
                          <td className="py-3 px-4 text-right font-mono tabular-nums text-slate-900 whitespace-nowrap">
                            {svc.defaultPrice !== null
                              ? formatMad(svc.defaultPrice)
                              : 'À définir par devis'}
                          </td>
                          <td className="py-3 px-4 whitespace-nowrap">
                            {svc.isArchived ? (
                              <span className="text-slate-500 font-medium">
                                Archivée
                              </span>
                            ) : svc.isActive ? (
                              <span className="text-emerald-700 font-medium">
                                Active
                              </span>
                            ) : (
                              <span className="text-amber-700 font-medium">
                                Inactive
                              </span>
                            )}
                          </td>
                          <td className="py-3 px-5 text-right whitespace-nowrap">
                            <div className="inline-flex items-center gap-1.5">
                              <button
                                type="button"
                                onClick={() => openEditService(svc)}
                                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded border border-slate-200 text-slate-700 hover:bg-slate-50"
                              >
                                <Edit3 className="h-3.5 w-3.5" aria-hidden="true" />
                                <span>Modifier</span>
                              </button>
                              <button
                                type="button"
                                onClick={() => handleArchiveToggle(svc)}
                                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded border border-slate-200 text-slate-700 hover:bg-slate-50"
                                title={
                                  svc.isArchived ? 'Restaurer' : 'Archiver'
                                }
                              >
                                {svc.isArchived ? (
                                  <>
                                    <RotateCcw
                                      className="h-3.5 w-3.5"
                                      aria-hidden="true"
                                    />
                                    <span>Restaurer</span>
                                  </>
                                ) : (
                                  <>
                                    <Archive
                                      className="h-3.5 w-3.5"
                                      aria-hidden="true"
                                    />
                                    <span>Archiver</span>
                                  </>
                                )}
                              </button>
                              <button
                                type="button"
                                onClick={() =>
                                  setConfirmDelete({
                                    type: 'service',
                                    id: svc.id,
                                    name: svc.name,
                                  })
                                }
                                aria-label={`Supprimer ${svc.name}`}
                                className="p-1.5 rounded border border-red-200 text-red-700 hover:bg-red-50"
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </button>
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </>
            )}

            {totalPages > 1 && (
              <div className="px-5 py-3 border-t border-slate-200 flex items-center justify-between text-xs text-slate-600">
                <span className="font-mono tabular-nums">
                  Page {page} / {totalPages}
                </span>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={page <= 1}
                    onClick={() => setPage((p) => Math.max(1, p - 1))}
                    className="px-3 py-1.5 rounded border border-slate-200 bg-white hover:bg-slate-50 disabled:opacity-50"
                  >
                    Précédent
                  </button>
                  <button
                    type="button"
                    disabled={page >= totalPages}
                    onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                    className="px-3 py-1.5 rounded border border-slate-200 bg-white hover:bg-slate-50 disabled:opacity-50"
                  >
                    Suivant
                  </button>
                </div>
              </div>
            )}
          </div>
        </>
      ) : (
        /* Categories Management Tab */
        <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
          <div className="md:hidden divide-y divide-slate-100 text-xs">
            {categories.map((cat) => (
              <div key={cat.id} className="p-4 space-y-2">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p className="font-semibold text-slate-900">
                      <span className="font-mono text-slate-400 mr-1.5">
                        #{cat.sortOrder}
                      </span>
                      {cat.name}
                    </p>
                    {cat.description && (
                      <p className="text-slate-500 mt-0.5">{cat.description}</p>
                    )}
                  </div>
                  <span
                    className={`font-medium shrink-0 ${
                      cat.isActive ? 'text-emerald-700' : 'text-amber-700'
                    }`}
                  >
                    {cat.isActive ? 'Active' : 'Inactive'}
                  </span>
                </div>
                <div className="flex items-center justify-between gap-2 pt-1">
                  <span className="font-mono tabular-nums text-[11px] text-slate-600">
                    {cat.activeServicesCount} / {cat.servicesCount} prestations
                  </span>
                  <div className="inline-flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => openEditCategory(cat)}
                      className="inline-flex items-center gap-1 px-3 py-1.5 min-h-[38px] rounded border border-slate-200 text-slate-700 hover:bg-slate-50"
                    >
                      <Edit3 className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Modifier</span>
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        setConfirmDelete({
                          type: 'category',
                          id: cat.id,
                          name: cat.name,
                        })
                      }
                      aria-label={`Supprimer ${cat.name}`}
                      className="p-2 min-h-[38px] min-w-[38px] inline-flex items-center justify-center rounded border border-red-200 text-red-700 hover:bg-red-50"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
              </div>
            ))}
          </div>

          <div className="hidden md:block overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                  <th className="py-3 px-5">Ordre</th>
                  <th className="py-3 px-4">Catégorie</th>
                  <th className="py-3 px-4">Description</th>
                  <th className="py-3 px-4 text-right">Prestations</th>
                  <th className="py-3 px-4">Statut</th>
                  <th className="py-3 px-5 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-xs">
                {categories.map((cat) => (
                  <tr key={cat.id} className="hover:bg-slate-50/70">
                    <td className="py-3.5 px-5 font-mono tabular-nums text-slate-600">
                      {cat.sortOrder}
                    </td>
                    <td className="py-3.5 px-4 font-semibold text-slate-900 whitespace-nowrap">
                      {cat.name}
                    </td>
                    <td className="py-3.5 px-4 text-slate-600 max-w-md">
                      {cat.description || '—'}
                    </td>
                    <td className="py-3.5 px-4 text-right font-mono tabular-nums text-slate-700 whitespace-nowrap">
                      {cat.activeServicesCount} / {cat.servicesCount}
                    </td>
                    <td className="py-3.5 px-4 whitespace-nowrap">
                      <span
                        className={`font-medium ${
                          cat.isActive ? 'text-emerald-700' : 'text-amber-700'
                        }`}
                      >
                        {cat.isActive ? 'Active' : 'Inactive'}
                      </span>
                    </td>
                    <td className="py-3.5 px-5 text-right whitespace-nowrap">
                      <div className="inline-flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => openEditCategory(cat)}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded border border-slate-200 text-slate-700 hover:bg-slate-50"
                        >
                          <Edit3 className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>Modifier</span>
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            setConfirmDelete({
                              type: 'category',
                              id: cat.id,
                              name: cat.name,
                            })
                          }
                          aria-label={`Supprimer ${cat.name}`}
                          className="p-1.5 rounded border border-red-200 text-red-700 hover:bg-red-50"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Service Create / Edit Modal */}
      {serviceModalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-2 sm:p-4 bg-slate-950/60"
          role="dialog"
          aria-modal="true"
        >
          <div className="w-full max-w-lg max-h-[92dvh] bg-white border border-slate-200 rounded-lg flex flex-col overflow-hidden">
            <div className="px-4 sm:px-6 py-4 border-b border-slate-200 flex items-center justify-between shrink-0">
              <h3 className="text-sm font-semibold text-slate-900">
                {editingService
                  ? 'Modifier la prestation'
                  : 'Nouvelle prestation au catalogue'}
              </h3>
              <button
                type="button"
                onClick={() => setServiceModalOpen(false)}
                className="p-1.5 rounded text-slate-500 hover:text-slate-900"
                aria-label="Fermer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <form onSubmit={handleSaveService} className="p-4 sm:p-6 space-y-4 text-xs overflow-y-auto">
              <div>
                <label className="block font-medium text-slate-700 mb-1">
                  Catégorie *
                </label>
                <select
                  required
                  value={svcCategoryId}
                  onChange={(e) => setSvcCategoryId(e.target.value)}
                  className="w-full px-3 py-2 border border-slate-200 rounded-md bg-white"
                >
                  <option value="" disabled>
                    Sélectionner une catégorie
                  </option>
                  {categories.map((c) => (
                    <option key={c.id} value={String(c.id)}>
                      {c.name}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block font-medium text-slate-700 mb-1">
                  Intitulé de la prestation *
                </label>
                <input
                  type="text"
                  required
                  value={svcName}
                  onChange={(e) => setSvcName(e.target.value)}
                  placeholder="Ex. Tenue de comptabilité mensuelle"
                  className="w-full px-3 py-2 border border-slate-200 rounded-md"
                />
              </div>

              <div>
                <label className="block font-medium text-slate-700 mb-1">
                  Description détaillée (optionnel)
                </label>
                <textarea
                  rows={2}
                  value={svcDescription}
                  onChange={(e) => setSvcDescription(e.target.value)}
                  placeholder="Précisions incluses par défaut dans les devis..."
                  className="w-full px-3 py-2 border border-slate-200 rounded-md"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block font-medium text-slate-700 mb-1">
                    Type de tarification *
                  </label>
                  <select
                    value={svcPricingMode}
                    onChange={(e) =>
                      setSvcPricingMode(e.target.value as PricingMode)
                    }
                    className="w-full px-3 py-2 border border-slate-200 rounded-md bg-white"
                  >
                    {PRICING_OPTIONS.map((p) => (
                      <option key={p.value} value={p.value}>
                        {p.label}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block font-medium text-slate-700 mb-1">
                    Unité de facturation
                  </label>
                  <input
                    type="text"
                    value={svcUnitLabel}
                    onChange={(e) => setSvcUnitLabel(e.target.value)}
                    placeholder="Forfait, Mois, Dossier, Acte..."
                    className="w-full px-3 py-2 border border-slate-200 rounded-md"
                  />
                </div>
              </div>

              <div>
                <label className="block font-medium text-slate-700 mb-1">
                  Prix indicatif HT en DH (optionnel — laisser vide si variable)
                </label>
                <input
                  type="number"
                  step="0.01"
                  min="0"
                  value={svcDefaultPrice}
                  onChange={(e) => setSvcDefaultPrice(e.target.value)}
                  placeholder="Aucun tarif par défaut"
                  className="w-full px-3 py-2 border border-slate-200 rounded-md font-mono tabular-nums"
                />
              </div>

              <label className="flex items-center gap-2 text-slate-700 pt-1">
                <input
                  type="checkbox"
                  checked={svcIsActive}
                  onChange={(e) => setSvcIsActive(e.target.checked)}
                  className="rounded border-slate-300"
                />
                <span>Prestation active et proposable dans les nouveaux devis</span>
              </label>

              <div className="pt-3 border-t border-slate-200 flex flex-col-reverse sm:flex-row justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setServiceModalOpen(false)}
                  className="px-4 py-2 min-h-[42px] sm:min-h-0 rounded-md border border-slate-200 text-slate-700 hover:bg-slate-50"
                >
                  Annuler
                </button>
                <button
                  type="submit"
                  disabled={savingService}
                  className="px-4 py-2 min-h-[42px] sm:min-h-0 rounded-md bg-navy-900 text-white hover:bg-navy-800 disabled:opacity-60"
                >
                  {savingService ? 'Enregistrement...' : 'Enregistrer'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Category Create / Edit Modal */}
      {catModalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-2 sm:p-4 bg-slate-950/60"
          role="dialog"
          aria-modal="true"
        >
          <div className="w-full max-w-md max-h-[92dvh] bg-white border border-slate-200 rounded-lg flex flex-col overflow-hidden">
            <div className="px-4 sm:px-6 py-4 border-b border-slate-200 flex items-center justify-between shrink-0">
              <h3 className="text-sm font-semibold text-slate-900">
                {editingCat ? 'Modifier la catégorie' : 'Nouvelle catégorie'}
              </h3>
              <button
                type="button"
                onClick={() => setCatModalOpen(false)}
                className="p-1.5 rounded text-slate-500 hover:text-slate-900"
                aria-label="Fermer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <form onSubmit={handleSaveCategory} className="p-4 sm:p-6 space-y-4 text-xs overflow-y-auto">
              <div>
                <label className="block font-medium text-slate-700 mb-1">
                  Nom de la catégorie *
                </label>
                <input
                  type="text"
                  required
                  value={catName}
                  onChange={(e) => setCatName(e.target.value)}
                  placeholder="Ex. AUDIT & COMMISSARIAT"
                  className="w-full px-3 py-2 border border-slate-200 rounded-md"
                />
              </div>

              <div>
                <label className="block font-medium text-slate-700 mb-1">
                  Description
                </label>
                <textarea
                  rows={2}
                  value={catDescription}
                  onChange={(e) => setCatDescription(e.target.value)}
                  className="w-full px-3 py-2 border border-slate-200 rounded-md"
                />
              </div>

              <div>
                <label className="block font-medium text-slate-700 mb-1">
                  Ordre d'affichage
                </label>
                <input
                  type="number"
                  min="0"
                  value={catSortOrder}
                  onChange={(e) => setCatSortOrder(e.target.value)}
                  className="w-full px-3 py-2 border border-slate-200 rounded-md font-mono tabular-nums"
                />
              </div>

              <label className="flex items-center gap-2 text-slate-700">
                <input
                  type="checkbox"
                  checked={catIsActive}
                  onChange={(e) => setCatIsActive(e.target.checked)}
                  className="rounded border-slate-300"
                />
                <span>Catégorie active</span>
              </label>

              <div className="pt-3 border-t border-slate-200 flex flex-col-reverse sm:flex-row justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setCatModalOpen(false)}
                  className="px-4 py-2 min-h-[42px] sm:min-h-0 rounded-md border border-slate-200 text-slate-700 hover:bg-slate-50"
                >
                  Annuler
                </button>
                <button
                  type="submit"
                  disabled={savingCat}
                  className="px-4 py-2 min-h-[42px] sm:min-h-0 rounded-md bg-navy-900 text-white hover:bg-navy-800 disabled:opacity-60"
                >
                  {savingCat ? 'Enregistrement...' : 'Enregistrer'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Delete Confirmation Modal */}
      {confirmDelete && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-2 sm:p-4 bg-slate-950/60"
          role="dialog"
          aria-modal="true"
        >
          <div className="w-full max-w-md bg-white border border-slate-200 rounded-lg p-4 sm:p-6 space-y-4">
            <h3 className="text-sm font-semibold text-slate-900">
              Confirmer la suppression
            </h3>
            <p className="text-xs text-slate-600 leading-relaxed">
              Voulez-vous vraiment supprimer{' '}
              <strong className="text-slate-900">{confirmDelete.name}</strong> ?
              {confirmDelete.type === 'service'
                ? ' Si cette prestation a déjà été utilisée dans un devis, utilisez plutôt l’archivage.'
                : ' La catégorie doit être vide de toute prestation.'}
            </p>
            <div className="flex flex-col-reverse sm:flex-row justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setConfirmDelete(null)}
                className="px-4 py-2 min-h-[40px] sm:min-h-0 rounded-md text-xs border border-slate-200 text-slate-700 hover:bg-slate-50"
              >
                Annuler
              </button>
              <button
                type="button"
                disabled={deleting}
                onClick={handleConfirmDelete}
                className="px-4 py-2 min-h-[40px] sm:min-h-0 rounded-md text-xs bg-red-700 text-white hover:bg-red-800 disabled:opacity-60"
              >
                {deleting ? 'Suppression...' : 'Supprimer'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

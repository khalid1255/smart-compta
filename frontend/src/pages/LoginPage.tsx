import { useState, type FormEvent } from 'react';
import { Lock, Shield, Building2, Eye, EyeOff } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { ApiError } from '../services/api';

type LoginMode = 'ADMIN' | 'CLIENT';

export function LoginPage() {
  const { authStatus, bootstrapAdmin, loginAdmin, loginClient } = useAuth();
  const [mode, setMode] = useState<LoginMode>('ADMIN');
  const [showPassword, setShowPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Bootstrap fields
  const [bootName, setBootName] = useState('');
  const [bootEmail, setBootEmail] = useState('');
  const [bootPassword, setBootPassword] = useState('');
  const [bootConfirm, setBootConfirm] = useState('');

  // Admin login fields
  const [adminEmail, setAdminEmail] = useState('');
  const [adminPassword, setAdminPassword] = useState('');

  // Client login fields
  const [ifNumber, setIfNumber] = useState('');
  const [accessCode, setAccessCode] = useState('');

  const requiresBootstrap = authStatus?.requiresBootstrap === true;

  const handleBootstrapSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);

    if (bootPassword.length < 10) {
      setError('Le mot de passe doit contenir au moins 10 caractères.');
      return;
    }
    if (bootPassword !== bootConfirm) {
      setError('Les deux mots de passe ne correspondent pas.');
      return;
    }

    setSubmitting(true);
    try {
      await bootstrapAdmin({
        email: bootEmail,
        fullName: bootName,
        password: bootPassword,
      });
    } catch (err) {
      setError(
        err instanceof ApiError
          ? err.message
          : 'Impossible de finaliser la configuration initiale.'
      );
    } finally {
      setSubmitting(false);
    }
  };

  const handleAdminSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      await loginAdmin({ email: adminEmail, password: adminPassword });
    } catch (err) {
      setError(
        err instanceof ApiError ? err.message : 'Échec de la connexion.'
      );
    } finally {
      setSubmitting(false);
    }
  };

  const handleClientSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      await loginClient({ ifNumber, accessCode });
    } catch (err) {
      setError(
        err instanceof ApiError ? err.message : 'Échec de la connexion.'
      );
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen bg-slate-50 flex flex-col lg:flex-row">
      {/* Left Institutional Brand Column */}
      <div className="lg:w-[44%] bg-navy-900 text-slate-100 p-5 sm:p-12 lg:p-16 flex flex-col justify-between border-b lg:border-b-0 lg:border-r border-navy-800">
        <div>
          <div className="flex items-center gap-3">
            <div
              className="h-10 w-10 rounded-md bg-navy-800 border border-gold-500/60 flex items-center justify-center text-gold-400 font-semibold text-base tracking-tight shrink-0"
              aria-hidden="true"
            >
              SC
            </div>
            <div>
              <span className="block text-lg font-semibold tracking-tight text-white">
                SMART COMPTA
              </span>
              <span className="block text-xs text-slate-400">
                Gestion comptable et fiscale · Maroc
              </span>
            </div>
          </div>

          <div className="mt-8 sm:mt-12 lg:mt-20 max-w-md space-y-4 sm:space-y-5">
            <p className="text-xs font-medium tracking-wide text-gold-400">
              Plateforme privée de cabinet
            </p>
            <h1 className="text-2xl sm:text-4xl font-semibold text-white leading-tight">
              Pilotage comptable, fiscal et documentaire sécurisé.
            </h1>
            <p className="text-sm text-slate-300 leading-relaxed">
              Espace unifié conçu pour le suivi multi-entreprises au Maroc :
              gestion des dossiers IF / ICE, échéancier fiscal, devis en MAD et
              accès isolé par société.
            </p>
          </div>
        </div>

        <div className="mt-8 sm:mt-12 pt-6 sm:pt-8 border-t border-navy-800 grid grid-cols-1 sm:grid-cols-2 gap-4 sm:gap-6 text-xs text-slate-300">
          <div>
            <p className="font-semibold text-white">Isolation par entreprise</p>
            <p className="mt-1 text-slate-400">
              Chaque société dispose de son Identifiant Fiscal et de son code
              d'accès chiffré indépendant.
            </p>
          </div>
          <div>
            <p className="font-semibold text-white">Conformité et traçabilité</p>
            <p className="mt-1 text-slate-400">
              Devise MAD (DH), fuseau horaire Africa/Casablanca et journal
              d'audit des accès.
            </p>
          </div>
        </div>
      </div>

      {/* Right Authentication Form Column */}
      <div className="flex-1 flex items-center justify-center p-4 sm:p-12">
        <div className="w-full max-w-md bg-white border border-slate-200 rounded-lg p-5 sm:p-8">
          {requiresBootstrap ? (
            <div>
              <div className="flex items-center gap-2.5 text-navy-900 mb-2">
                <Shield className="h-5 w-5 text-gold-600" aria-hidden="true" />
                <h2 className="text-xl font-semibold">
                  Configuration initiale Administrateur
                </h2>
              </div>
              <p className="text-sm text-slate-600 mb-6">
                Créez le compte administrateur principal du cabinet. Cette étape
                est unique et verrouillée après validation.
              </p>

              {error && (
                <div
                  role="alert"
                  className="mb-5 p-3 rounded-md bg-red-50 border border-red-200 text-xs text-red-800"
                >
                  {error}
                </div>
              )}

              <form onSubmit={handleBootstrapSubmit} className="space-y-4">
                <div>
                  <label
                    htmlFor="boot-name"
                    className="block text-xs font-medium text-slate-700 mb-1.5"
                  >
                    Nom complet du responsable
                  </label>
                  <input
                    id="boot-name"
                    type="text"
                    required
                    value={bootName}
                    onChange={(e) => setBootName(e.target.value)}
                    placeholder="Ex. Cabinet El Idrissi"
                    className="w-full px-3.5 py-2.5 text-sm border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-navy-900/20 focus:border-navy-900"
                  />
                </div>

                <div>
                  <label
                    htmlFor="boot-email"
                    className="block text-xs font-medium text-slate-700 mb-1.5"
                  >
                    Email professionnel
                  </label>
                  <input
                    id="boot-email"
                    type="email"
                    required
                    autoComplete="email"
                    value={bootEmail}
                    onChange={(e) => setBootEmail(e.target.value)}
                    placeholder="contact@cabinet-maroc.ma"
                    className="w-full px-3.5 py-2.5 text-sm border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-navy-900/20 focus:border-navy-900"
                  />
                </div>

                <div>
                  <label
                    htmlFor="boot-password"
                    className="block text-xs font-medium text-slate-700 mb-1.5"
                  >
                    Mot de passe (10 caractères minimum)
                  </label>
                  <div className="relative">
                    <input
                      id="boot-password"
                      type={showPassword ? 'text' : 'password'}
                      required
                      minLength={10}
                      autoComplete="new-password"
                      value={bootPassword}
                      onChange={(e) => setBootPassword(e.target.value)}
                      className="w-full px-3.5 py-2.5 pr-10 text-sm border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-navy-900/20 focus:border-navy-900"
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword((prev) => !prev)}
                      aria-label={
                        showPassword
                          ? 'Masquer le mot de passe'
                          : 'Afficher le mot de passe'
                      }
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-slate-500 hover:text-slate-800"
                    >
                      {showPassword ? (
                        <EyeOff className="h-4 w-4" />
                      ) : (
                        <Eye className="h-4 w-4" />
                      )}
                    </button>
                  </div>
                </div>

                <div>
                  <label
                    htmlFor="boot-confirm"
                    className="block text-xs font-medium text-slate-700 mb-1.5"
                  >
                    Confirmer le mot de passe
                  </label>
                  <input
                    id="boot-confirm"
                    type={showPassword ? 'text' : 'password'}
                    required
                    minLength={10}
                    autoComplete="new-password"
                    value={bootConfirm}
                    onChange={(e) => setBootConfirm(e.target.value)}
                    className="w-full px-3.5 py-2.5 text-sm border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-navy-900/20 focus:border-navy-900"
                  />
                </div>

                <button
                  type="submit"
                  disabled={submitting}
                  className="w-full mt-2 py-2.5 px-4 min-h-[44px] rounded-md text-sm font-medium text-white bg-navy-900 hover:bg-navy-800 transition-colors disabled:opacity-60"
                >
                  {submitting
                    ? 'Initialisation en cours...'
                    : 'Créer le compte administrateur'}
                </button>
              </form>
            </div>
          ) : (
            <div>
              <div className="mb-6">
                <h2 className="text-xl font-semibold text-slate-900">
                  Connexion à SMART COMPTA
                </h2>
                <p className="text-sm text-slate-600 mt-1">
                  Sélectionnez votre espace d'accès sécurisé.
                </p>
              </div>

              {/* Segmented Role Switcher */}
              <div
                role="tablist"
                aria-label="Type de compte"
                className="grid grid-cols-2 gap-1 p-1 bg-slate-100 rounded-md mb-6"
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={mode === 'ADMIN'}
                  onClick={() => {
                    setMode('ADMIN');
                    setError(null);
                  }}
                  className={`flex items-center justify-center gap-1.5 sm:gap-2 py-2 px-2 sm:px-3 min-h-[42px] sm:min-h-0 rounded text-xs font-medium transition-colors whitespace-nowrap ${
                    mode === 'ADMIN'
                      ? 'bg-white text-navy-900 shadow-xs border border-slate-200'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  <Lock className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  <span>Espace Cabinet</span>
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={mode === 'CLIENT'}
                  onClick={() => {
                    setMode('CLIENT');
                    setError(null);
                  }}
                  className={`flex items-center justify-center gap-1.5 sm:gap-2 py-2 px-2 sm:px-3 min-h-[42px] sm:min-h-0 rounded text-xs font-medium transition-colors whitespace-nowrap ${
                    mode === 'CLIENT'
                      ? 'bg-white text-navy-900 shadow-xs border border-slate-200'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  <Building2
                    className="h-3.5 w-3.5 shrink-0"
                    aria-hidden="true"
                  />
                  <span>Espace Entreprise</span>
                </button>
              </div>

              {error && (
                <div
                  role="alert"
                  className="mb-5 p-3 rounded-md bg-red-50 border border-red-200 text-xs text-red-800"
                >
                  {error}
                </div>
              )}

              {mode === 'ADMIN' ? (
                <form onSubmit={handleAdminSubmit} className="space-y-4">
                  <div>
                    <label
                      htmlFor="admin-email"
                      className="block text-xs font-medium text-slate-700 mb-1.5"
                    >
                      Email administrateur
                    </label>
                    <input
                      id="admin-email"
                      type="email"
                      required
                      autoComplete="email"
                      value={adminEmail}
                      onChange={(e) => setAdminEmail(e.target.value)}
                      placeholder="admin@cabinet.ma"
                      className="w-full px-3.5 py-2.5 text-sm border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-navy-900/20 focus:border-navy-900"
                    />
                  </div>

                  <div>
                    <label
                      htmlFor="admin-password"
                      className="block text-xs font-medium text-slate-700 mb-1.5"
                    >
                      Mot de passe
                    </label>
                    <div className="relative">
                      <input
                        id="admin-password"
                        type={showPassword ? 'text' : 'password'}
                        required
                        autoComplete="current-password"
                        value={adminPassword}
                        onChange={(e) => setAdminPassword(e.target.value)}
                        className="w-full px-3.5 py-2.5 pr-10 text-sm border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-navy-900/20 focus:border-navy-900"
                      />
                      <button
                        type="button"
                        onClick={() => setShowPassword((prev) => !prev)}
                        aria-label={
                          showPassword
                            ? 'Masquer le mot de passe'
                            : 'Afficher le mot de passe'
                        }
                        className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-slate-500 hover:text-slate-800"
                      >
                        {showPassword ? (
                          <EyeOff className="h-4 w-4" />
                        ) : (
                          <Eye className="h-4 w-4" />
                        )}
                      </button>
                    </div>
                  </div>

                  <button
                    type="submit"
                    disabled={submitting}
                    className="w-full mt-2 py-2.5 px-4 min-h-[44px] rounded-md text-sm font-medium text-white bg-navy-900 hover:bg-navy-800 transition-colors disabled:opacity-60"
                  >
                    {submitting
                      ? 'Vérification...'
                      : 'Se connecter au cabinet'}
                  </button>
                </form>
              ) : (
                <form onSubmit={handleClientSubmit} className="space-y-4">
                  <div>
                    <label
                      htmlFor="client-if"
                      className="block text-xs font-medium text-slate-700 mb-1.5"
                    >
                      Identifiant Fiscal (IF)
                    </label>
                    <input
                      id="client-if"
                      type="text"
                      required
                      value={ifNumber}
                      onChange={(e) => setIfNumber(e.target.value)}
                      placeholder="Ex. 45891234"
                      className="w-full px-3.5 py-2.5 text-sm font-mono border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-navy-900/20 focus:border-navy-900"
                    />
                  </div>

                  <div>
                    <label
                      htmlFor="client-code"
                      className="block text-xs font-medium text-slate-700 mb-1.5"
                    >
                      Code d'accès entreprise
                    </label>
                    <div className="relative">
                      <input
                        id="client-code"
                        type={showPassword ? 'text' : 'password'}
                        required
                        value={accessCode}
                        onChange={(e) => setAccessCode(e.target.value)}
                        placeholder="SC-XXXX-XXXX"
                        className="w-full px-3.5 py-2.5 pr-10 text-sm font-mono border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-navy-900/20 focus:border-navy-900"
                      />
                      <button
                        type="button"
                        onClick={() => setShowPassword((prev) => !prev)}
                        aria-label={
                          showPassword
                            ? "Masquer le code d'accès"
                            : "Afficher le code d'accès"
                        }
                        className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-slate-500 hover:text-slate-800"
                      >
                        {showPassword ? (
                          <EyeOff className="h-4 w-4" />
                        ) : (
                          <Eye className="h-4 w-4" />
                        )}
                      </button>
                    </div>
                  </div>

                  <button
                    type="submit"
                    disabled={submitting}
                    className="w-full mt-2 py-2.5 px-4 min-h-[44px] rounded-md text-sm font-medium text-white bg-navy-900 hover:bg-navy-800 transition-colors disabled:opacity-60"
                  >
                    {submitting
                      ? 'Vérification...'
                      : "Accéder à l'espace entreprise"}
                  </button>
                </form>
              )}

              <p className="mt-6 pt-4 border-t border-slate-100 text-xs text-slate-500 leading-relaxed">
                Accès strictement privé. Aucune inscription publique n'est
                disponible : les codes entreprises sont délivrés uniquement par
                votre cabinet comptable.
              </p>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

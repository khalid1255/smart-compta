interface StatusTextProps {
  status: string;
}

export function StatusText({ status }: StatusTextProps) {
  const normalized = status.toUpperCase();
  if (
    normalized === 'ACTIVE' ||
    normalized === 'PAYÉE' ||
    normalized === 'DÉCLARÉE' ||
    normalized === 'ACCEPTÉ' ||
    normalized === 'VALIDÉ'
  ) {
    return (
      <span className="text-xs font-medium text-emerald-700">
        {normalized === 'ACTIVE' ? 'Actif' : status}
      </span>
    );
  }
  if (
    normalized === 'SUSPENDED' ||
    normalized === 'EN RETARD' ||
    normalized === 'REFUSÉ' ||
    normalized === 'NON PAYÉE'
  ) {
    return (
      <span className="text-xs font-medium text-red-700">
        {normalized === 'SUSPENDED' ? 'Suspendu' : status}
      </span>
    );
  }
  if (
    normalized === 'EN COURS' ||
    normalized === 'À TRAITER' ||
    normalized === 'ENVOYÉ' ||
    normalized === 'ENVOYÉE' ||
    normalized === 'PARTIELLEMENT PAYÉE' ||
    normalized === 'REÇU' ||
    normalized === 'EN COURS DE TRAITEMENT' ||
    normalized === 'DOCUMENT À CORRIGER' ||
    normalized === 'DOCUMENT TRANSMIS' ||
    normalized === 'EN VÉRIFICATION'
  ) {
    return (
      <span className="text-xs font-medium text-amber-700">{status}</span>
    );
  }
  if (normalized === 'ÉMISE' || normalized === 'EN ATTENTE') {
    return (
      <span className="text-xs font-medium text-navy-900">{status}</span>
    );
  }
  if (normalized === 'ANNULÉE' || normalized === 'ANNULÉ') {
    return (
      <span className="text-xs font-medium text-slate-400 line-through">
        {status}
      </span>
    );
  }
  return <span className="text-xs font-medium text-slate-600">{status}</span>;
}

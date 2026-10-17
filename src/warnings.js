/**
 * Filtro de avisos de Node — se importa ANTES que cualquier otro módulo.
 *
 * Silencia ÚNICAMENTE el DEP0040 ("The `punycode` module is deprecated")
 * que emite tmi.js al cargar su dependencia interna. No tiene efecto en el
 * comportamiento (punycode sigue funcionando; es solo un aviso de retiro).
 * Todos los demás avisos de Node pasan con normalidad.
 */
const origEmit = process.emitWarning.bind(process);

process.emitWarning = (warning, ...args) => {
  const msg =
    typeof warning === "string" ? warning : warning && warning.message ? warning.message : "";
  const type =
    typeof args[0] === "string"
      ? args[0]
      : args[0] && typeof args[0] === "object"
        ? args[0].type
        : warning && warning.name;

  if (msg.includes("punycode") && type === "DeprecationWarning") return;
  return origEmit(warning, ...args);
};

export {};

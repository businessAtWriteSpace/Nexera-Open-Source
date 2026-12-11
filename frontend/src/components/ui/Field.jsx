export default function Field({
  label,
  error,
  rightSlot,
  className = "",
  ...props
}) {
  return (
    <label className={`nexera-field ${className}`.trim()}>
      <span className="nexera-label">{label}</span>
      <span className="nexera-input-wrap">
        <input className="nexera-input" {...props} />
        {rightSlot}
      </span>
      {error ? <span className="nexera-error">{error}</span> : null}
    </label>
  );
}

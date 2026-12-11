export default function Button({
  children,
  type = "button",
  variant = "primary",
  className = "",
  ...props
}) {
  return (
    <button
      type={type}
      className={`nexera-button nexera-button-${variant} inline-flex cursor-pointer items-center justify-center gap-2 leading-none ${className}`.trim()}
      {...props}
    >
      {children}
    </button>
  );
}

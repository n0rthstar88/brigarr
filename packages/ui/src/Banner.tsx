export function Banner(props: { children: React.ReactNode }) {
  return <div className="hm-banner" role="status">{props.children}</div>;
}

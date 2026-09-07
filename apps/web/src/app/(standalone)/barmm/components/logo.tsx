export default function Logo() {
  return (
    <div className="pointer-events-none absolute top-0 left-0 z-50 flex items-center px-4 py-4 md:px-8">
      {/* eslint-disable-next-line @next/next/no-img-element -- static logo asset */}
      <img
        src="/ppcrv-logo.png"
        alt="PPCRV"
        className="h-9 w-9 shrink-0 object-contain"
      />
      <span className="ml-1 font-display text-[28px] leading-[39px] text-logo">
        PPCRV
      </span>
      <span className="hidden sm:inline-block ml-2 border-l border-border py-1 pl-2 text-[16px] font-semibold text-body tracking-wider uppercase">
        Parish Pastoral Council for Responsible Voting
      </span>
    </div>
  );
}

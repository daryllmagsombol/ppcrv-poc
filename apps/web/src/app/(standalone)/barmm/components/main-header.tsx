interface MainHeaderProps {
  title: string;
  lastUpdated: string | null;
}

export default function MainHeader({ title, lastUpdated }: Readonly<MainHeaderProps>) {
  return (
    <div className="mb-4 flex flex-col gap-2">
      <h1 className="text-[32px] font-extrabold leading-tight text-primary text-center md:text-left md:text-[40px] md:leading-[54px]">
        PPCRV Unofficial Parallel count for {title}
      </h1>
      {lastUpdated && (
        <p className="text-[15px] font-medium text-body text-center md:text-left lg:text-right md:text-base">
          Data last updated: <span className="font-bold">{lastUpdated}</span>
        </p>
      )}
    </div>
  );
}

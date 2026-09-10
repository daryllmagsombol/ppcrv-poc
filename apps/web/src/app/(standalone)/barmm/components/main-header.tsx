interface MainHeaderProps {
  title: string;
}

export default function MainHeader({ title }: Readonly<MainHeaderProps>) {
  return (
    <h1 className="mb-4 text-[32px] font-extrabold leading-tight text-primary text-center md:text-left md:text-[40px] md:leading-[54px]">
      {title}
    </h1>
  );
}

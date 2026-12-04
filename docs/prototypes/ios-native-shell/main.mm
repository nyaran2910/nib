#import <UIKit/UIKit.h>
extern "C" void nib_native_start();
namespace ffi { extern "C" void start_app(); }
int main(int argc, char *argv[]) {
  nib_native_start();
  ffi::start_app();
  return 0;
}
